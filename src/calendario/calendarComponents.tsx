'use client';

import type { ReactNode } from 'react';
import type {
  Components,
  DateHeaderProps,
  EventProps,
  HeaderProps,
  View,
} from 'react-big-calendar';
import { format, isSameDay } from 'date-fns';
import { es } from 'date-fns/locale';
import type { RbcEvent } from '@/calendario/rbcAdapter';
import type { ClinicEvent } from '@/lib/types-calendar';
import { EVENT_COLORS, shortProcedure } from '@/lib/types-calendar';
import type { EventStatus } from '@/calendario/event/eventSchema';
import { STATUS_CHIP, btnSecondary, chipCls, glassBar, glassChip, glassCard } from '@/calendario/glass';
import { withAlpha } from '@/calendario/eventTint';
import { cn } from '@/lib/utils';
import { formatClock12 } from '@/calendario/timezone';
import type { CalendarView } from '@/calendario/range';

const VIEW_LABELS: Record<CalendarView, string> = {
  month: 'Mes',
  week: 'Semana',
  work_week: 'Semana laboral',
  day: 'Día',
  agenda: 'Agenda',
  birthdays: 'Cumpleaños',
};

const NAV_ICONS: Record<string, ReactNode> = {
  TODAY: 'Hoy',
  PREV: '‹',
  NEXT: '›',
};

/** Stable per-dentist accent (map the name onto the EVENT_COLORS swatch). */
export function dentistColor(dentist: string): string {
  const name = (dentist || '').trim();
  if (!name) return '#9ca3af';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return EVENT_COLORS[hash % EVENT_COLORS.length].value;
}

function timeRange(ev: ClinicEvent): string {
  const start = ev.start_time || '09:00';
  const end = ev.end_time || ev.start_time || start;
  return `${start} – ${end}`;
}

/** Dental event pill — dentist dot + patient name, procedure badge on date-wide cells (C21). */
export function EventPill({ event, title, slotStart }: EventProps<RbcEvent>) {
  const clinic = event.resource;
  const isDob = clinic.is_dob_event || clinic.event_type === 'dob';
  // RBC passes slotStart/slotEnd only on the month/all-day path (EventCell)
  // — where slotStart spans the whole range — and in the month "+N más" popup
  // (slotStart only; `overlay.end` is undefined there). Time-grid events
  // arrive with just {event, title} (TimeGridEvent). So `slotStart` presence
  // is what marks a cell-rendered pill; checking `fullDay` would hide the
  // badge in the popup because the popup never fills in slotEnd.
  const showBadge = Boolean(slotStart) && Boolean(clinic.procedure) && !isDob;
  const name = clinic.patient_name || title || 'Evento';

  return (
    <div
      className="flex w-full min-w-0 items-center gap-1.5 px-1.5 py-0.5 text-slate-100"
      title={`${name} · ${timeRange(clinic)}${clinic.procedure ? ` · ${clinic.procedure}` : ''}${clinic.dentist ? ` · ${clinic.dentist}` : ''}`}
    >
      {isDob ? (
        <span
          className="h-2 w-2 shrink-0 rounded-full ring-1 ring-white/40"
          style={{ backgroundColor: '#ec4899' }}
          aria-hidden="true"
        >
          🎂
        </span>
      ) : (
        <span
          className="h-2 w-2 shrink-0 rounded-full ring-1 ring-white/40"
          style={{ backgroundColor: dentistColor(clinic.dentist) }}
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 flex-1 truncate text-[10px] leading-tight sm:text-xs font-medium">
        {name}
      </span>
      {showBadge ? (
        <span className="hidden min-w-0 shrink truncate rounded bg-white/15 px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-white/90 ring-1 ring-white/20 backdrop-blur-[2px] sm:inline">
          {shortProcedure(clinic.procedure)}
        </span>
      ) : null}
      {isDob && (
        <span className={chipCls('violet', 'text-[9px] font-semibold uppercase tracking-wide')}>
          Cumpleaños
        </span>
      )}
    </div>
  );
}

/** Agenda date header — feed-style es-HN day badge (WhatsApp look). Rendered
 *  once per day group (rowSpan), so it reads as a clean section divider. */
export function AgendaDateHeader({ day }: { day: Date; label?: string }) {
  const today = isSameDay(day, new Date());
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const weekday = cap(format(day, 'EEEE', { locale: es })); // "Sábado"
  const dayMonth = cap(format(day, "d 'de' MMM", { locale: es })); // "26 de sep"

  return (
    <div className="flex flex-col items-start gap-1 whitespace-nowrap pr-2">
      <span
        className={cn(
          glassChip,
          'text-[10px] font-semibold uppercase tracking-wider',
          today
            ? 'border-teal-400/40 bg-teal-400/15 text-teal-700 dark:text-teal-200'
            : 'border-slate-500/20 bg-slate-500/10 text-slate-500 dark:text-slate-400'
        )}
      >
        {today ? 'Hoy' : weekday}
      </span>
      <span className="text-[11px] font-medium text-slate-500 dark:text-slate-500">{dayMonth}</span>
    </div>
  );
}

/** Agenda time cell — muted es-HN clock range in a mono feed slot. */
export function AgendaTimeCell({ label }: { label?: string }) {
  if (!label) return null;
  return (
    <span
      className={cn(
        glassChip,
        'whitespace-nowrap border-teal-400/25 bg-teal-400/10 font-mono text-[11px] text-teal-700 dark:text-teal-300'
      )}
    >
      {label}
    </span>
  );
}

/** Agenda event card — 3px color bar, muted hierarchy, status chip right. */
export function AgendaEventCard({ event, title }: EventProps<RbcEvent>) {
  const clinic = event.resource;
  const isDob = clinic.is_dob_event || clinic.event_type === 'dob';
  const status = (clinic.status ?? 'scheduled') as EventStatus;
  const chip = STATUS_CHIP[status] ?? STATUS_CHIP.scheduled;
  const name = clinic.patient_name || title || 'Evento';
  const procedure = clinic.procedure?.trim();
  const dentist = clinic.dentist?.trim();
  const range =
    !isDob && (clinic.start_time || clinic.end_time)
      ? `${formatClock12(clinic.start_time)} – ${formatClock12(clinic.end_time)}`
      : '';

  return (
    <div
      className={cn(
        glassCard,
        'flex items-center gap-2.5 rounded-lg py-2 pl-3 pr-2 transition-colors hover:bg-slate-100/70 dark:hover:bg-slate-800/50'
      )}
      style={{
        borderLeftWidth: 3,
        borderLeftColor: withAlpha(isDob ? '#ec4899' : event.color || '#0d9488', 0.85),
      }}
      title={`${name}${isDob ? ' · Cumpleaños' : ''}${procedure ? ` · ${procedure}` : ''}${dentist ? ` · ${dentist}` : ''}`}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: isDob ? '#ec4899' : dentistColor(clinic.dentist) }}
        aria-hidden="true"
      >
        {isDob ? '🎂' : ''}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">
            {name}
          </span>
          {isDob ? (
            <span className={chipCls('violet', 'text-[9px] font-semibold uppercase tracking-wide')}>
              Cumpleaños
            </span>
          ) : (
            <span className={cn(chipCls(chip.tone), 'shrink-0 font-semibold')}>
              {chip.label}
            </span>
          )}
        </div>
        <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
          {isDob
            ? `Cumpleaños · ${clinic.notes || 'Ya felicitado este año' || 'Pendiente'}`
            : [procedure, dentist].filter(Boolean).join(' · ') || 'Cita'}
        </p>
        {range ? (
          <p className="mt-1 text-xs font-mono tabular-nums text-teal-600 dark:text-teal-300">{range}</p>
        ) : null}
      </div>
    </div>
  );
}

/** es toolbar — Today / back / next plus the view switcher (C32 groundwork).
 *
 *  RESPONSIVE: the bar stacks into a column on phones and only becomes a
 *  single row from `sm` up. Inline it was a single `flex-wrap` line, so on a
 *  320–400px screen the switcher wrapped *under* the label and the row grew to
 *  two uneven lines that pushed the grid down. Every control also carries a
 *  40px touch target on coarse pointers (h-10 below `sm`, back to h-8 above)
 *  so `Mes/Semana/Día/Agenda` stay comfortably tappable. */
export function CalendarToolbar({ label, locationName, view, views, onNavigate, onView }: {
  label: string;
  locationName?: string;
  view: CalendarView;
  views: CalendarView[];
  onNavigate: (action: 'TODAY' | 'PREV' | 'NEXT' | Date) => void;
  onView: (view: CalendarView) => void;
}) {
  const viewList = views;
  // 40px (2.5rem) touch height on phones, 32px pill density from `sm` up.
  const touchCls = 'h-10 sm:h-8';
  const activeCls =
    `px-2.5 rounded-full border text-sm font-semibold shadow-sm transition-all ${touchCls} ` +
    'border-teal-500/60 bg-teal-500/20 text-teal-700 dark:text-teal-300';
  const idleCls =
    `px-2.5 rounded-full border text-sm font-medium transition-all ${touchCls} ` +
    'border-slate-300/80 bg-slate-100/60 text-slate-600 hover:bg-slate-200/70 ' +
    'dark:border-slate-700/60 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-700/50';

  const navBtn = (which: 'TODAY' | 'PREV' | 'NEXT', aria: string) => (
    <button
      type="button"
      onClick={() => onNavigate(which)}
      aria-label={aria}
      className={cn(btnSecondary, 'rounded-full px-4', touchCls)}
    >
      {NAV_ICONS[which]}
    </button>
  );

  return (
    <div
      className={cn(
        glassBar,
        'rbc-toolbar flex flex-col gap-2 p-3 sm:flex-row sm:flex-wrap sm:items-center'
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => onNavigate('TODAY')}
          className={cn(btnSecondary, 'rounded-full px-4', touchCls)}
        >
          Hoy
        </button>
        {navBtn('PREV', 'Anterior')}
        {navBtn('NEXT', 'Siguiente')}
      </div>
      <div className="flex min-w-0 flex-1 items-center justify-center gap-2 sm:justify-start">
        <span className="px-1 text-center text-base font-semibold text-slate-100 sm:text-left">
          {label}
        </span>
        {locationName ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-teal-400/25 bg-teal-400/10 px-2.5 py-1 text-xs font-medium text-teal-200">
            <span className="h-1.5 w-1.5 rounded-full bg-teal-400" aria-hidden="true" />
            {locationName}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1 sm:ml-auto">
        {viewList.map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => onView(v)}
            aria-pressed={v === view}
            className={v === view ? cn('rbc-active', activeCls) : idleCls}
          >
            {VIEW_LABELS[v] ?? v}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Week/day column header — es weekday + date (Monday-first comes from the localizer). */
export function WeekdayHeader({ date }: HeaderProps) {
  return (
    <div className="flex items-center justify-center gap-1.5 py-1.5 text-gray-600 dark:text-gray-300">
      <span className="text-[10px] font-semibold uppercase tracking-wide">
        {format(date, 'EEEEEE', { locale: es })}
      </span>
      <span className="text-sm font-bold">{format(date, 'd', { locale: es })}</span>
    </div>
  );
}

/** Month cell date header — day number with a today highlight. */
export function MonthDateHeader({ date, isOffRange }: DateHeaderProps) {
  const today = isSameDay(date, new Date());
  return (
    // No padding here: the date-number strip in rbc-theme.css supplies it, so
    // padding it again would double the inset.
    <div className="flex items-center justify-end">
      <span
        className={cn(
          'h-6 w-6 flex items-center justify-center rounded-full text-xs font-medium',
          today && 'bg-teal-600 text-white font-bold',
          !today && !isOffRange && 'text-gray-600 dark:text-gray-300',
          // Leading days of the previous month. The stock `.rbc-off-range`
          // tint targets the cell text, which this span overrides, so without
          // this they render as full-strength in-range numbers.
          !today && isOffRange && 'text-gray-400 dark:text-gray-500'
        )}
      >
        {format(date, 'd', { locale: es })}
      </span>
    </div>
  );
}

/** Month weekday bar — renders the label only, never a date. */
export function MonthWeekdayHeader({ label }: HeaderProps) {
  return <span role="columnheader">{label}</span>;
}

export const calendarComponents: Components<RbcEvent, object> = {
  event: EventPill,
  header: WeekdayHeader,
  // `month.dateHeader` is the slot RBC actually reads. `month.header` is dead
  // config, so registering there left RBC to fall back to its own header and
  // render stock `button.rbc-button-link` day cells.
  month: { dateHeader: MonthDateHeader, header: MonthWeekdayHeader },
  agenda: {
    event: AgendaEventCard,
    time: AgendaTimeCell,
    date: AgendaDateHeader,
  },
};