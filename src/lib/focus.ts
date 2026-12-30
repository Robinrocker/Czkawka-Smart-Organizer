/**
 * 焦点是否由键盘移动而来。Chromium 在派发 keydown 之前就会把当前焦点改判为 :focus-visible，
 * 按键处理里再查已经分不清鼠标点过的按钮，所以在获得焦点时就记下来。
 */
let last: EventTarget | null = null
let keyboard = false

document.addEventListener('focusin', (e) => {
  // 切到别的窗口再回来会对同一个元素重新触发，沿用原来的判断
  if (e.target === last) return
  last = e.target
  keyboard = (e.target as Element).matches(':focus-visible')
}, true)
document.addEventListener('pointerdown', () => {
  keyboard = false
}, true)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') last = null
}, true)

/** 用 Tab 走到按钮、链接或复选框上：空格与回车应当按下它，而不是执行页面快捷键。 */
export const keyboardOnControl = (target: Element) => keyboard && !!target.closest?.('button, a, input')
