import { Pressable } from './Controls'
import type { ReactNode } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react'
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  CalendarGridBody,
  CalendarGridHeader,
  CalendarHeaderCell,
  DateInput,
  DatePicker,
  DateSegment,
  Dialog,
  Group,
  Heading,
  Popover
} from 'react-aria-components'
import {
  fieldClassName,
  FieldLabel,
  FieldMessages,
  type FieldChromeProps
} from './Field'
import { formatISODateValue, parseISODateValue } from './dateValue'

export interface DatePickerFieldProps extends FieldChromeProps {
  portalContainer?: Element
  value: string
  onChange: (value: string) => void
  placeholder?: string
  isClearable?: boolean
  isDisabled?: boolean
  isInvalid?: boolean
  isRequired?: boolean
  minValue?: string
  maxValue?: string
  name?: string
  'aria-label'?: string
}

export function DatePickerField({
  value,
  portalContainer,
  onChange,
  label,
  description,
  errorMessage,
  icon,
  isClearable = false,
  size = 'standard',
  variant = 'filled',
  className,
  controlClassName,
  isDisabled,
  isInvalid = Boolean(errorMessage),
  isRequired,
  minValue,
  maxValue,
  name,
  'aria-label': ariaLabel
}: DatePickerFieldProps) {
  const accessibleName = ariaLabel || (typeof label === 'string' ? label : 'date')

  return (
    <DatePicker
      className={fieldClassName(className)}
      data-size={size}
      data-variant={variant}
      value={parseISODateValue(value)}
      onChange={(next) => onChange(formatISODateValue(next))}
      isDisabled={isDisabled}
      isInvalid={isInvalid}
      isRequired={isRequired}
      minValue={parseISODateValue(minValue || '') || undefined}
      maxValue={parseISODateValue(maxValue || '') || undefined}
      aria-label={ariaLabel}
      name={name}
      granularity="day"
    >
      <FieldLabel>{label}</FieldLabel>
      <Group className={['atelier-date-group', controlClassName].filter(Boolean).join(' ')}>
        {icon ? <span className="atelier-control-icon" aria-hidden="true">{icon}</span> : null}
        <DateInput className="atelier-date-input">
          {(segment) => <DateSegment className="atelier-date-segment" segment={segment} />}
        </DateInput>
        {isClearable && value ? (
          <Pressable
            type="button"
            className="atelier-control-action"
            aria-label={`Clear ${accessibleName}`}
            onClick={() => onChange('')}
          >
            <X size={12} aria-hidden="true" />
          </Pressable>
        ) : null}
        <Button className="atelier-control-action atelier-date-trigger" aria-label={`Open ${accessibleName} calendar`}>
          <CalendarDays size={14} aria-hidden="true" />
        </Button>
      </Group>
      <FieldMessages description={description} errorMessage={errorMessage} />
      <Popover UNSTABLE_portalContainer={portalContainer} className="atelier-popover atelier-calendar-popover" placement="bottom start">
        <Dialog className="atelier-calendar-dialog">
          <Calendar className="atelier-calendar">
            <header className="atelier-calendar-header">
              <Button slot="previous" className="atelier-calendar-nav" aria-label="Previous month">
                <ChevronLeft size={15} aria-hidden="true" />
              </Button>
              <Heading className="atelier-calendar-heading" />
              <Button slot="next" className="atelier-calendar-nav" aria-label="Next month">
                <ChevronRight size={15} aria-hidden="true" />
              </Button>
            </header>
            <CalendarGrid className="atelier-calendar-grid">
              <CalendarGridHeader>
                {(day) => <CalendarHeaderCell className="atelier-calendar-weekday">{day}</CalendarHeaderCell>}
              </CalendarGridHeader>
              <CalendarGridBody>
                {(date) => <CalendarCell className="atelier-calendar-cell" date={date} />}
              </CalendarGridBody>
            </CalendarGrid>
          </Calendar>
        </Dialog>
      </Popover>
    </DatePicker>
  )
}
