class Storage {
  constructor() {
    this.tables = new Map()
    this.refs = {}
    this.minted = 0
  }

  async get(table, id) {
    const rows = this._rows(table)
    return { data: id === undefined ? [...rows.values()] : (rows.get(id) ?? null) }
  }

  async put(table, row) {
    const stored = { ...row, id: row.id ?? String(++this.minted) }
    this._rows(table).set(stored.id, stored)
    return { data: stored }
  }

  async del(table, id) {
    this._rows(table).delete(id)
  }

  _rows(table) {
    if (!this.tables.has(table)) this.tables.set(table, new Map())
    return this.tables.get(table)
  }
}

export { Storage }
