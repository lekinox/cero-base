function resource(name, said) {
  return {
    refs: {},
    ready: () => said.push('open ' + name),
    suspend: () => said.push('suspend ' + name),
    resume: () => said.push('resume ' + name),
    close: () => said.push('close ' + name)
  }
}

export { resource }
