import {
  DateInput,
  DateSegment,
  TimeField as AriaTimeField
} from 'react-aria-components'
import {
  fieldClassName,
  FieldLabel,
  FieldMessages,
  type FieldChromeProps
} from './Field'
import { formatTimeValue, parseTimeValue } from './dateValue'

export interface TimeFieldProps extends FieldChromeProps {
  value: string
  onChange: (value: string) => void
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  name?: string
  'aria-label'?: string
}

export function TimeField({
  value,
  onChange,
  label,
  description,
  errorMessage,
  icon,
  size = 'standard',
  variant = 'filled',
  className,
  controlClassName,
  isDisabled,
  isInvalid = Boolean(errorMessage),
  isRequired,
  name,
  'aria-label': ariaLabel
}: TimeFieldProps) {
  return (
    <AriaTimeField
      className={fieldClassName(className)}
      data-size={size}
      data-variant={variant}
      value={parseTimeValue(value)}
      onChange={(next) => onChange(formatTimeValue(next))}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      isRequired={isRequired}
      aria-label={ariaLabel}
      name={name}
      hourCycle={24}
      granularity="minute"
    >
      <FieldLabel>{label}</FieldLabel>
      <div className={['atelier-date-group', controlClassName].filter(Boolean).join(' ')}>
        {icon ? <span className="atelier-control-icon" aria-hidden="true">{icon}</span> : null}
        <DateInput className="atelier-date-input">
          {(segment) => <DateSegment className="atelier-date-segment" segment={segment} />}
        </DateInput>
      </div>
      <FieldMessages description={description} errorMessage={errorMessage} />
    </AriaTimeField>
  )
}
