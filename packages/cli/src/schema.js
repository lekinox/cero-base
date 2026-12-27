import { t } from '@cero-base/cero'

export const schema = {
  profile: t.single({ name: t.string }),
  handovers: t.collection({ box: t.string, sealed: t.string }),
  app: {
    profile: t.single({ name: t.string }),
    config: t.single({
      publicKeys: t.json,
      namespace: t.string,
      quorum: t.uint,
      next: t.json,
      previous: t.json
    }),
    keys: t.collection({ key: t.required(t.string) }, { own: true }),
    releases: t.collection({
      version: t.required(t.string),
      source: t.required(t.string),
      request: t.string,
      live: t.bool
    }),
    signatures: t.collection(
      { release: t.required(t.string), signature: t.required(t.string) },
      { own: true }
    )
  }
}
