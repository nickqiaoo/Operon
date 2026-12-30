/** Some endpoints answer a failure as `{ error }` instead of failing; this turns it into a thrown error. */
export function unwrap<T extends { error?: string }>(res: T): T {
  if (res.error) throw new Error(res.error)
  return res
}
