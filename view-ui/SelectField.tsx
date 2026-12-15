import "./select.css"
import type { ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import {
  Button,
  ListBox,
  ListBoxItem,
  Popover,
  Select,
  SelectValue
} from 'react-aria-components'
import {
  fieldClassName,
  FieldLabel,
  FieldMessages,
  type FieldChromeProps
} from './Field'

const EMPTY_KEY = '__atelier_empty__'

export interface SelectOption {
  value: string
  label: string
  disabled?: boolean
}

export interface SelectFieldProps extends FieldChromeProps {
  portalContainer?: HTMLElement
  /** Where the list opens; a control at the bottom of a panel opens upward. */
  placement?: 'bottom start' | 'top start'
  /** Cap for the list's height, e.g. the room inside the panel it is portalled into. */
  maxHeight?: number
  value: string
  onChange: (value: string) => void
  options: SelectOption[]
  placeholder?: string
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  name?: string
  triggerPrefix?: ReactNode
  /** How an option is drawn, in the list and as the value; its `label` stays its name. */
  renderOption?: (option: SelectOption) => ReactNode
  'aria-label'?: string
}

export function SelectField({
  portalContainer,
  placement = 'bottom start',
  maxHeight,
  value,
  onChange,
  options,
  placeholder,
  label,
  description,
  errorMessage,
  icon,
  triggerPrefix,
  renderOption,
  size = 'standard',
  variant = 'filled',
  className,
  controlClassName,
  isDisabled,
  isInvalid = Boolean(errorMessage),
  isRequired,
  name,
  'aria-label': ariaLabel
}: SelectFieldProps) {
  const items = options.map((option) => ({ ...option, id: option.value === '' ? EMPTY_KEY : option.value }))
  const hasEmptyOption = options.some((option) => option.value === '')
  const selectedKey = value === '' ? (hasEmptyOption ? EMPTY_KEY : null) : value

  return (
    <Select data-part="select"
      className={fieldClassName(className)}
      data-size={size}
      data-variant={variant}
      selectedKey={selectedKey}
      onSelectionChange={(key) => onChange(key === EMPTY_KEY || key == null ? '' : String(key))}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      isRequired={isRequired}
      aria-label={ariaLabel}
      name={name}
      placeholder={placeholder}
    >
      <FieldLabel>{label}</FieldLabel>
      <Button className={['atelier-select-trigger', controlClassName].filter(Boolean).join(' ')}>
        {icon ? <span className="atelier-control-icon" aria-hidden="true">{icon}</span> : null}
        {triggerPrefix ? <span className="atelier-control-prefix">{triggerPrefix}</span> : null}
        <SelectValue className="atelier-select-value">{renderOption ? ({ defaultChildren, selectedItem }) => selectedItem ? renderOption(selectedItem as SelectOption) : defaultChildren : undefined}</SelectValue>
        <ChevronDown className="atelier-select-chevron" size={14} aria-hidden="true" />
      </Button>
      <FieldMessages description={description} errorMessage={errorMessage} />
      <Popover UNSTABLE_portalContainer={portalContainer} className="atelier-popover atelier-select-popup" placement={placement} maxHeight={maxHeight}>
        <ListBox className="atelier-listbox" items={items}>
          {(option) => (
            <ListBoxItem
              id={option.id}
              textValue={option.label}
              isDisabled={option.disabled}
              className="atelier-listbox-item"
            >
              {({ isSelected }) => (
                <>
                  <span>{renderOption ? renderOption(option) : option.label}</span>
                  {isSelected ? <Check size={13} strokeWidth={2.5} aria-hidden="true" /> : null}
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </Select>
  )
}
