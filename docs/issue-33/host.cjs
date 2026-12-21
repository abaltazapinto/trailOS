// Run the PR's TS in memory. Keep the Expo SQLite JS layer, substituting node:sqlite
// for native calls. These promises do not model Android scheduling or disk latency.
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

module.exports = function host(dir, stats, time) {
  class NativeDatabase {
    constructor(file) { this.db = new DatabaseSync(file); }
    async initAsync() {}
    async closeAsync() { this.db.close(); }
    async execAsync(sql) {
      if (sql === 'BEGIN') stats.transactions++;
      this.db.exec(sql);
    }
    async prepareAsync(statement, sql) {
      statement.query = this.db.prepare(sql);
      statement.query.setReturnArrays(true);
      statement.points = /INSERT INTO track_points/.test(sql);
      statement.read = statement.query.columns().length > 0;
    }
  }

  class NativeStatement {
    async runAsync(db, params) {
      const values = Object.values(params);
      if (this.points) stats.executions++;
      if (!this.read) return { ...this.query.run(...values), firstRowValues: null };
      this.rows = this.query.all(...values);
      return { firstRowValues: this.rows.shift() ?? null, changes: 0, lastInsertRowId: 0 };
    }
    async getColumnNamesAsync() { return this.query.columns().map(c => c.name); }
    async stepAsync() { return this.rows.shift(); }
    async getAllAsync() { return this.rows; }
    async finalizeAsync() { this.query = null; }
  }

  const picker = {};
  class File {
    constructor(uri) { this.uri = uri; }
    get size() { return fs.statSync(this.uri).size; }
    bytes() { return time('read', () => fs.promises.readFile(this.uri)); }
    text() { return time('read', () => fs.promises.readFile(this.uri, 'utf8')); }
    delete() {} // Reuse synthetic files.
  }

  const mocks = {
    'react-native': { Platform: { OS: 'android' } },
    './ExpoSQLite': { defaultDatabaseDirectory: dir, NativeDatabase, NativeStatement, ensureDatabasePathExistsAsync() {} },
    './SQLiteDevToolsClient': { registerDatabaseForDevToolsAsync() {}, unregisterDatabaseForDevToolsAsync() {} },
    'expo-document-picker': { getDocumentAsync: async () => ({ assets: [picker], canceled: false }) },
    'expo-file-system': { File },
    'expo/fetch': {},
    '@maplibre/maplibre-react-native': {},
    react: { useRef: () => ({}), useMemo: fn => fn() },
    'react/jsx-runtime': { jsx, jsxs: jsx },
  };
  function jsx(type, props) { return props; }
  const modules = new Map();
  function load(file, source) {
    if (modules.has(file)) return modules.get(file);
    const exports = {};
    modules.set(file, exports);
    const { outputText } = ts.transpileModule(source ?? fs.readFileSync(file, 'utf8'), {
      fileName: file, compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
      },
    });
    function resolve(name) {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      if (name.startsWith('.')) return load(path.resolve(path.dirname(file), name + '.ts'));
      return require(name);
    }
    new Function('require', 'exports', outputText)(resolve, exports);
    return exports;
  }

  mocks['expo-sqlite'] = load(path.resolve('node_modules/expo-sqlite/src/SQLiteDatabase.ts'));
  const src = file => load(path.resolve('src', file));
  return {
    picker,
    loadBaseline: source => load(path.resolve('src/storage/baseline.ts'), source),
    activities: src('storage/activities.ts'), routes: src('storage/plannedRoutes.ts'),
    fit: src('integrations/garmin/fitActivity.ts'), gpx: src('integrations/gpx/parseGpx.ts'),
    ...src('integrations/garmin/importer.ts'), ...src('integrations/gpx/importFile.ts'),
    routeMap: src('components/RouteMap.tsx').default,
  };
};
