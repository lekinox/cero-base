class Memory {
  constructor() {
    this.tables = new Map()
    this.refs = {}
    this.minted = 0
  }

  put(table, row) {
    const id = row.id || String(++this.minted)
    this._rows(table).set(id, { ...row, id })
    return this.get(table, id)
  }

  get(table, id) {
    return this._rows(table).get(id) ?? null
  }

  list(table) {
    return [...this._rows(table).values()]
  }

  del(table, id) {
    this._rows(table).delete(id)
  }

  _rows(table) {
    if (!this.tables.has(table)) this.tables.set(table, new Map())
    return this.tables.get(table)
  }
}

export { Memory }
