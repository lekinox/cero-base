import { profileSync, handleSync, calls } from '@cero-base/cero/extensions'

export const extensions = [profileSync(), handleSync(), calls()]
