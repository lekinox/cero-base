import { bundled, calls } from '@cero-base/cero/extensions'

export const extensions = [...bundled, calls()]
