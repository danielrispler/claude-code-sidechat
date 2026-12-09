// Only Sidechat-authored errors carry a pack key. Engine diagnostics remain literal text.
export const windowError = (key, values) => Object.assign(new Error(key), { notice: { key, values } })
export const errorForWindow = err => err.notice ?? String(err.message ?? err)
