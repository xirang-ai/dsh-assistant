/**
 * 侧栏入口图标：一个带星火的对话气泡。
 *
 * @module
 */
import type { JSX } from 'react'

/** 侧栏图标；颜色跟随当前文字色。 */
export function AssistantIcon(props: { readonly size?: number; readonly active?: boolean }): JSX.Element {
  const size = props.size ?? 18
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 15.5a2.5 2.5 0 0 1-2.5 2.5H8l-4 3V6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5z" />
      <path d="M12 8.2l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1L9 11.2l2.1-.9z" />
    </svg>
  )
}
