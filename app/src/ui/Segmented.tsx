import { useLayoutEffect, useRef } from 'react'

/**
 * The DS segmented control: one choice of a few, each a button marked with `aria-checked`. The selected fill is one
 * thumb that slides under the item picked.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  readonly label: string
  readonly options: readonly { readonly value: T; readonly label: string }[]
  readonly value: T
  readonly onChange: (value: T) => void
}) {
  const group = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const placed = useRef(false)

  // The thumb's place comes from the laid-out item, so it is measured; the first placement doesn't slide.
  useLayoutEffect(() => {
    const checked = group.current?.querySelector<HTMLElement>('button[aria-checked="true"]')
    const element = thumb.current
    if (checked == null || element === null) return
    element.toggleAttribute('data-still', !placed.current)
    element.style.width = `${checked.offsetWidth}px`
    element.style.transform = `translateX(${checked.offsetLeft}px)`
    placed.current = true
  })

  return (
    <div ref={group} className="pd-seg" role="radiogroup" aria-label={label}>
      <span ref={thumb} className="pd-seg-thumb" aria-hidden="true" />
      {options.map((option) => (
        // biome-ignore lint/a11y/useSemanticElements: the DS styles `.pd-seg > button[aria-checked]`, not radio inputs
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
