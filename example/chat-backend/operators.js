import { cero } from '@cero-base/cero/extensions'

export const operators = {
  async upload(me, file) {
    await cero.tx(me, async (batch) => {
      const { data } = await cero.put(batch.files, file)
      await cero.set(batch.profile, { avatar: data.id })
    })
    return cero.get(me.profile)
  }
}
