import type { KeyboardEvent } from 'react'

/**
 * Whether a keydown belongs to an IME composition (Japanese, Chinese, Korean).
 * Enter confirms the conversion and Escape cancels it, so a field must not act
 * on those keys. Safari can report isComposing as false on the confirming
 * Enter, so keyCode 229 is checked as well.
 */
export function isComposingKey(e: KeyboardEvent): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229
}
