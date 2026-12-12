const isBun = typeof globalThis.Bun !== 'undefined';
const sqlite = isBun ? await import('bun:sqlite') : await import('node:sqlite');

export const DatabaseSync = isBun
  ? class extends sqlite.Database {
    #statements = new Set();
    #statementRegistry = new FinalizationRegistry((reference) => this.#statements.delete(reference));

    constructor(path, options = {}) {
      super(path, { readonly: options.readOnly === true, strict: true });
    }

    prepare(sql) {
      const statement = super.prepare(sql);
      const reference = new WeakRef(statement);
      this.#statements.add(reference);
      this.#statementRegistry.register(statement, reference);
      return {
        all: (...parameters) => statement.all(...parameters),
        get: (...parameters) => statement.get(...parameters) ?? undefined,
        run: (...parameters) => statement.run(...parameters),
      };
    }

    close() {
      for (const reference of this.#statements) reference.deref()?.finalize();
      this.#statements.clear();
      super.close();
    }
  }
  : sqlite.DatabaseSync;
