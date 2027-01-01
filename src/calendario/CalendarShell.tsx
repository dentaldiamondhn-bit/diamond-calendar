'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { addMonths, addDays, startOfWeek, endOfWeek } from 'date-fns';
import { Plus, Loader2, PanelRightClose, PanelRightOpen, X } from 'lucide-react';
import type { View } from 'react-big-calendar';
import type { ClinicEvent, Task } from '@/lib/types-calendar';
import { eventsToRbc, dateToDateStr, dateToTimeStr } from '@/calendario/rbcAdapter';
import { viewToRange, type CalendarView } from '@/calendario/range';
import { CLINIC_TIME_ZONE, clinicWallClockTimestamp, addMinutesToTime } from '@/calendario/timezone';
import { useSwipeNavigation } from '@/calendario/useSwipeNavigation';
import {
  useCalendarEvents,
  useCalendarTasks,
  useCalendarReminders,
  useEventReminders,
  useCalendarMutations,
  useDobEvents,
} from '@/calendario/hooks/useCalendarData';
import { useCalendarRealtime } from '@/calendario/hooks/useCalendarRealtime';
import CalendarSkeleton from '@/calendario/CalendarSkeleton';
import DayDetail from '@/components/calendar-new/DayDetail';
import TaskPanel from '@/components/calendar-new/TaskPanel';
import ReminderPanel from '@/components/calendar-new/ReminderPanel';
import EventModal, { type ModalPrefill } from '@/components/calendar-new/EventModal';
import EventDetailDrawer from '@/components/calendar-new/EventDetailDrawer';
import ConflictOverrideDialog from '@/components/calendar-new/ConflictOverrideDialog';
import { useToast } from '@/components/calendar-new/Toast';
import type { RbcEvent } from '@/calendario/rbcAdapter';
import type { DragDropResult } from '@/calendario/RbcCalendar';
import { findDentistOverlap, conflictMessage, dragTargetUpdates, resizeTargetUpdates } from '@/calendario/calendarDnD';
import { isDentistConflictError } from '@/calendario/calendarRepository';
import { btnPrimary, btnSecondary } from '@/calendario/glass';
import { cn } from '@/lib/utils';
import BirthdaysView from '@/calendario/BirthdaysView';
import { CalendarToolbar } from '@/calendario/calendarComponents';
import { useActiveClinicLocation } from '@/hooks/useActiveClinicLocation';
import { getClinicBusinessHours } from '@/lib/clinicHours';

const RbcCalendar = dynamic(() => import('@/calendario/RbcCalendar'), {
  ssr: false,
  loading: () => <CalendarSkeleton />,
});

const VIEWS: CalendarView[] = ['month', 'week', 'day', 'agenda', 'birthdays'];

function parseDateStr(s: string | null): Date {
  if (s) {
    const [y, mo, d] = s.split('-').map((n) => parseInt(n, 10));
    if (y && mo && d) return new Date(y, mo - 1, d);
  }
  return new Date();
}

function initialView(): CalendarView {
  if (typeof window === 'undefined') return 'month';
  const v = new URLSearchParams(window.location.search).get('view');
  return (VIEWS as string[]).includes(v || '') ? (v as CalendarView) : 'month';
}

function initialDateStr(): string {
  if (typeof window === 'undefined') return dateToDateStr(new Date());
  const d = new URLSearchParams(window.location.search).get('date');
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : dateToDateStr(new Date());
}

/** Format YYYY-MM-DD as "mes de YYYY" in es-HN, anchored at noon clinic time
 *  so UTC midnight never shifts into the previous month (America/Tegucigalpa = UTC-6). */
function monthLabelEsHN(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return dateKey;
  return clinicWallClockTimestamp(dateKey, '12:00').toLocaleDateString('es-HN', {
    timeZone: CLINIC_TIME_ZONE,
    month: 'long',
    year: 'numeric',
  });
}

/** Format YYYY-MM-DD as "EEEE, d 'de' MMMM 'de' yyyy" in es-HN (day view header). */
function dayLabelEsHN(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return dateKey;
  return clinicWallClockTimestamp(dateKey, '12:00').toLocaleDateString('es-HN', {
    timeZone: CLINIC_TIME_ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** Format a week range anchored on `date` as "16 – 22 de noviembre de 2026" or
 *  "30 nov – 6 dic 2026" when crossing months. */
function weekRangeLabelEsHN(date: Date): string {
  const from = startOfWeek(date, { weekStartsOn: 1 });
  const to = endOfWeek(date, { weekStartsOn: 1 });
  const fromKey = dateToDateStr(from);
  const toKey = dateToDateStr(to);

  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fromKey);
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(toKey);
  if (!m1 || !m2) return `${fromKey} – ${toKey}`;

  const sameMonth = m1[1] === m2[1] && m1[2] === m2[2];

  const dayNum = (key: string) => {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!mm) return key;
    return clinicWallClockTimestamp(key, '12:00').toLocaleDateString('es-HN', {
      timeZone: CLINIC_TIME_ZONE,
      day: 'numeric',
    });
  };

  const monthYear = (key: string) => {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!mm) return key;
    return clinicWallClockTimestamp(key, '12:00').toLocaleDateString('es-HN', {
      timeZone: CLINIC_TIME_ZONE,
      month: 'long',
      year: 'numeric',
    });
  };

  const monthShort = (key: string) => {
    const mm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (!mm) return key;
    return clinicWallClockTimestamp(key, '12:00').toLocaleDateString('es-HN', {
      timeZone: CLINIC_TIME_ZONE,
      month: 'short',
    });
  };

  const d1 = dayNum(fromKey);
  const d2 = dayNum(toKey);

  if (sameMonth) {
    return `${d1} – ${d2} de ${monthYear(fromKey)}`;
  }
  return `${d1} ${monthShort(fromKey)} – ${d2} ${monthShort(toKey)} ${m2[1]}`;
}

/** View-aware header label. Always anchored on the active `date`, never on
 *  `range.from` (which for month grids starts in the previous month). */
function headerLabel(view: CalendarView, date: Date): string {
  const dateKey = dateToDateStr(date);
  switch (view) {
    case 'day':
      return dayLabelEsHN(dateKey);
    case 'week':
    case 'work_week':
      return weekRangeLabelEsHN(date);
    case 'birthdays':
      return `Cumpleaños · ${monthLabelEsHN(dateKey)}`;
    case 'agenda':
    case 'month':
    default:
      return monthLabelEsHN(dateKey);
  }
}

/** Period a "next/previous" swipe moves, per view (mirrors RBC's toolbar). */
function swipeStep(view: CalendarView, date: Date, direction: 1 | -1): Date {
  switch (view) {
    case 'week':
      return addDays(date, direction * 7);
    case 'day':
      return addDays(date, direction);
    case 'month':
    case 'agenda':
    case 'birthdays':
    default:
      return addMonths(date, direction);
  }
}

interface Props {
  userId: string;
}

export default function CalendarShell({ userId }: Props) {
  const { push } = useToast();
  const { location: activeLocation, loading: locationLoading } = useActiveClinicLocation();
  const activeLocationId = activeLocation?.id ?? '';
  const businessHours = useMemo(
    () => getClinicBusinessHours(activeLocation?.business_hours),
    [activeLocation?.business_hours]
  );
  const [view, setView] = useState<CalendarView>(initialView);
  const [date, setDate] = useState<Date>(() => parseDateStr(initialDateStr()));
  const [selectedDate, setSelectedDate] = useState<string | null>(initialDateStr());
  const [modalOpen, setModalOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<ClinicEvent | null>(null);
  const [modalPrefill, setModalPrefill] = useState<ModalPrefill | null>(null);
  const [drawerEvent, setDrawerEvent] = useState<ClinicEvent | null>(null);
  /** Duplicate flow (request #3) — modal hydrates a NEW event copied from this one. */
  const [duplicateOf, setDuplicateOf] = useState<ClinicEvent | null>(null);

  // Collapsible right sidebar (details/reminders/tasks). Starts collapsed on
  // every screen size — the toolbar toggle opens it. Below lg the panels stay
  // visible stacked under the calendar (mobile); collapsing only ever hides
  // the sidebar on wide screens so the grid can use the full width.
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Server-side dentist conflict (409 DENTIST_CONFLICT) — offer a force-save.
  const [conflictOverride, setConflictOverride] = useState<{ message: string; retry: () => Promise<void> } | null>(null);
  const [conflictBusy, setConflictBusy] = useState(false);

  // The fetch window is derived from view + date (deterministic URL restore),
  // and mirrored into ?from=&to= for deep links / debugging.
  const range = useMemo(() => viewToRange(view, date), [view, date]);

  // Touch-only swipe navigation: left/right flicks flip month/week/day. The
  // "just swiped" flag is consumed by the slot/event handlers below so RBC's
  // touch selection side-effects (modal / drawer) never fire from a swipe.
  const { onTouchStartCapture, onTouchMoveCapture, onTouchEndCapture, onTouchCancelCapture, justSwipedRef } =
    useSwipeNavigation(
      useCallback(
        (direction: 1 | -1) => setDate((current) => swipeStep(view, current, direction)),
        [view],
      ),
    );

  const consumeSwipe = () => {
    const swiped = justSwipedRef.current;
    justSwipedRef.current = false;
    return swiped;
  };

  const eventsQuery = useCalendarEvents(range, activeLocationId, !locationLoading);
  const dobEventsQuery = useDobEvents(range);
  const tasksQuery = useCalendarTasks();
  const remindersQuery = useCalendarReminders();
  const mutations = useCalendarMutations();
  useCalendarRealtime(true);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set('view', view);
    params.set('date', dateToDateStr(date));
    params.set('from', range.from);
    params.set('to', range.to);
    window.history.replaceState(null, '', `?${params.toString()}`);
  }, [view, date, range]);

  const events = useMemo(() => eventsQuery.data ?? [], [eventsQuery.data]);
  const dobEvents = useMemo(() => (view === 'birthdays' ? dobEventsQuery.data ?? [] : []), [
    dobEventsQuery.data,
    view,
  ]);

  // Chronological merge: clinical events + projected read-only birthday events
  // (only merged when viewing the Cumpleaños tab).
  const allEvents = useMemo(() => [...events, ...dobEvents], [events, dobEvents]);

  // Phase 5 — push deep-link: `?eventId=` (calendar notification tap) opens the
  // event drawer + day view once that event is in the cache, then drops the
  // param so a later refetch never re-opens it.
  useEffect(() => {
    if (events.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const raw = params.get('eventId');
    if (!raw) return;
    const id = Number(raw);
    if (!Number.isFinite(id)) return;
    const ev = events.find((e) => e.id === id);
    if (!ev) return;
    setView('day');
    setDate(parseDateStr(ev.date));
    setSelectedDate(ev.date);
    setDrawerEvent(ev);
    setEditingEvent(null);
    params.delete('eventId');
    window.history.replaceState(null, '', `?${params.toString()}`);
  }, [events]);
  const tasks = tasksQuery.data ?? [];
  const reminders = remindersQuery.data ?? [];
  const eventIds = useMemo(() => events.map((e) => e.id), [events]);
  const eventRemindersQuery = useEventReminders(eventIds);
  const eventReminders = eventRemindersQuery.data ?? [];

  const rbcEvents = useMemo(() => eventsToRbc(allEvents), [allEvents]);

  // Keep the drawer's event in sync with the freshest query data (SSE or refetch).
  // Without this, the drawer shows a frozen snapshot and never live-updates.
  const liveDrawerEvent = useMemo(() => {
    if (!drawerEvent) return null;
    return events.find((e) => e.id === drawerEvent.id) ?? drawerEvent;
  }, [drawerEvent, events]);

  // Chronological order (date, then start time) of every loaded event — the
  // sequence the event-detail drawer's prev/next nav steps through.
  const sortedEvents = useMemo(
    () =>
      [...events].sort(
        (a, b) =>
          (a.date || '').localeCompare(b.date || '') ||
          (a.start_time || '00:00').localeCompare(b.start_time || '00:00')
      ),
    [events],
  );

  /** Move the detail drawer to the previous/next event (wraps at both ends). */
  const moveDrawerEvent = useCallback(
    (dir: 1 | -1) => {
      if (!liveDrawerEvent || sortedEvents.length === 0) return;
      const idx = sortedEvents.findIndex((e) => e.id === liveDrawerEvent.id);
      const nextIdx = idx === -1 ? 0 : (idx + dir + sortedEvents.length) % sortedEvents.length;
      const next = sortedEvents[nextIdx];
      setDrawerEvent(next);
      setSelectedDate(next.date);
    },
    [liveDrawerEvent, sortedEvents],
  );

  const drawerPosition = useMemo(() => {
    if (!liveDrawerEvent || sortedEvents.length === 0) return { position: 0, total: 0 };
    const idx = sortedEvents.findIndex((e) => e.id === liveDrawerEvent.id);
    return { position: idx === -1 ? 0 : idx + 1, total: sortedEvents.length };
  }, [liveDrawerEvent, sortedEvents]);

  const invalidateForModal = () => {
    eventsQuery.refetch();
    tasksQuery.refetch();
    remindersQuery.refetch();
  };

  const addTask = async (
    title: string,
    priority: Task['priority'],
    due_date: string,
    remind_at: string | null = null,
    repeat_every_days: number | null = null
  ) => {
    try {
      await mutations.addTask.mutateAsync({ title, priority, due_date, remind_at, repeat_every_days });
      push('Tarea añadida', 'success');
    } catch {
      push('No se pudo añadir la tarea', 'error');
    }
  };

  const toggleTask = async (task: Task) => {
    try {
      await mutations.toggleTask.mutateAsync({ id: task.id, completed: !task.completed });
    } catch {
      push('No se pudo actualizar la tarea', 'error');
    }
  };

  const deleteTask = async (id: number) => {
    try {
      await mutations.deleteTask.mutateAsync(id);
      push('Tarea eliminada', 'success');
    } catch {
      push('No se pudo eliminar la tarea', 'error');
    }
  };

  const addReminder = async (message: string, remind_at: string) => {
    try {
      await mutations.addReminder.mutateAsync({ message, remind_at });
      push('Recordatorio fijado', 'success');
    } catch {
      push('No se pudo fijar el recordatorio', 'error');
    }
  };

  const dismissReminder = async (id: number) => {
    try {
      await mutations.dismissReminder.mutateAsync({ id, dismissed: true });
    } catch {
      push('No se pudo descartar el recordatorio', 'error');
    }
  };

  const deleteReminder = async (id: number) => {
    try {
      await mutations.deleteReminder.mutateAsync(id);
      push('Recordatorio eliminado', 'success');
    } catch {
      push('No se pudo eliminar el recordatorio', 'error');
    }
  };

  const deleteEventReminder = async (eventId: number, reminderId: number) => {
    try {
      await mutations.deleteEventReminder.mutateAsync({ eventId, reminderId });
      push('Recordatorio de cita eliminado', 'success');
    } catch {
      push('No se pudo eliminar el recordatorio de la cita', 'error');
    }
  };

  const openNewEvent = () => {
    setEditingEvent(null);
    setModalPrefill(null);
    setDuplicateOf(null);
    setDrawerEvent(null);
    setModalOpen(true);
  };

  /** Open the create modal pre-filled with a DOB event's patient details ("Agendar cita"). */
  const openScheduleCita = (event: ClinicEvent) => {
    setModalPrefill({
      start: businessHours.open,
      end: addMinutesToTime(businessHours.open, 30),
      patient_id: event.patient_id || '',
      patient_name: event.patient_name,
      phone: event.phone,
      phone_country: event.phone_country,
    });
    setEditingEvent(null);
    setDuplicateOf(null);
    setDrawerEvent(null);
    setSelectedDate(event.date);
    setModalOpen(true);
  };

  const openEditEvent = (event: ClinicEvent) => {
    setEditingEvent(event);
    setModalPrefill(null);
    setDuplicateOf(null);
    setDrawerEvent(null);
    setModalOpen(true);
  };

  /** Request #3 — copy any cita into a new, still-editable one (own reminders). */
  const openDuplicateEvent = (event: ClinicEvent) => {
    setSelectedDate(event.date);
    setDuplicateOf(event);
    setEditingEvent(null);
    setModalPrefill(null);
    setDrawerEvent(null);
    setModalOpen(true);
  };

  /**
   * Phase 3 C17 — clicking/pressing a slot pre-fills the create modal with the
   * slot's times. Month/agenda views have no time granularity, so they fall back
   * to the clinic default window.
   */
  const handleSelectSlot = (slot: { start: Date; end: Date }) => {
    if (consumeSwipe()) return;
    setSelectedDate(dateToDateStr(slot.start));
    const timeView = view === 'week' || view === 'day';
    setModalPrefill({
      start: timeView ? dateToTimeStr(slot.start) : businessHours.open,
      end: timeView ? dateToTimeStr(slot.end) : addMinutesToTime(businessHours.open, 30),
    });
    setEditingEvent(null);
    setDuplicateOf(null);
    setDrawerEvent(null);
    setModalOpen(true);
  };

  /** Phase 3 C18 — selecting an event opens the detail drawer (Edit/Delete inside). */
  const handleSelectEvent = (rbcEvent: RbcEvent) => {
    if (consumeSwipe()) return;
    setSelectedDate(dateToDateStr(rbcEvent.start));
    setDrawerEvent(rbcEvent.resource);
  };

  /** Day list rows: owned events go straight to edit; shared ones open the read-only drawer. */
  const handleDayDetailClick = (ev: ClinicEvent) => {
    if (ev.user_id === userId) {
      openEditEvent(ev);
    } else {
      setSelectedDate(ev.date);
      setDrawerEvent(ev);
    }
  };

  /**
   * Phase 4 C10 — drop carries a new slot. Month/all-day drops only rebase the
   * date (no time granularity); time views carry exact times. A same-dentist
   * collision blocks the move with a clear message (C12).
   */
  const handleEventDrop = async ({ event, start, end, isAllDay }: DragDropResult) => {
    const clinic = event.resource;
    // Invitees can see shared events but only the owner may move them.
    if (clinic.user_id !== userId) {
      push('No puedes mover una cita que no es tuya.', 'error');
      return;
    }
    const updates = dragTargetUpdates(clinic, start, end, isAllDay, view === 'month');
    const colliding = findDentistOverlap(
      events,
      clinic,
      updates.date ?? clinic.date,
      updates.start_time ?? clinic.start_time,
      updates.end_time ?? clinic.end_time
    );
    if (colliding) {
      push(conflictMessage(clinic, colliding), 'error');
      return;
    }
    const perform = (force: boolean) =>
      mutations.updateEvent.mutateAsync({
        id: clinic.id,
        updates: force ? { ...updates, force_conflict: true } : updates,
      });
    try {
      await perform(false);
      push('Cita movida', 'success');
    } catch (err) {
      if (isDentistConflictError(err)) {
        push(err.message, 'error');
        setConflictOverride({
          message: err.message,
          retry: async () => {
            await perform(true);
            push('Cita movida', 'success');
          },
        });
      } else {
        push('No se pudo mover la cita', 'error');
      }
    }
  };

  /** Phase 4 C11 — resize only moves the end bound (clamped, overlap-checked). */
  const handleEventResize = async ({ event, end }: DragDropResult) => {
    const clinic = event.resource;
    if (clinic.user_id !== userId) {
      push('No puedes mover una cita que no es tuya.', 'error');
      return;
    }
    const updates = resizeTargetUpdates(clinic, end);
    const colliding = findDentistOverlap(
      events,
      clinic,
      clinic.date,
      clinic.start_time,
      updates.end_time ?? clinic.end_time
    );
    if (colliding) {
      push(`No se puede extender: ${conflictMessage(clinic, colliding)}`, 'error');
      return;
    }
    const perform = (force: boolean) =>
      mutations.updateEvent.mutateAsync({
        id: clinic.id,
        updates: force ? { ...updates, force_conflict: true } : updates,
      });
    try {
      await perform(false);
      push('Cita actualizada', 'success');
    } catch (err) {
      if (isDentistConflictError(err)) {
        push(err.message, 'error');
        setConflictOverride({
          message: err.message,
          retry: async () => {
            await perform(true);
            push('Cita actualizada', 'success');
          },
        });
      } else {
        push('No se pudo actualizar la cita', 'error');
      }
    }
  };

  const confirmConflictOverride = async () => {
    if (!conflictOverride) return;
    const retry = conflictOverride.retry;
    setConflictBusy(true);
    setConflictOverride(null);
    try {
      await retry();
    } catch {
      push('No se pudo guardar de todos modos', 'error');
    } finally {
      setConflictBusy(false);
    }
  };

  const queryError = eventsQuery.error || tasksQuery.error || remindersQuery.error;

  // Only block on true cold-boot (no cached data at all). View switches use
// keepPreviousData so the previous range stays visible while the new one loads.
if (eventsQuery.isPending && !eventsQuery.data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="flex flex-col items-center gap-3">
          <Loader2 className="animate-spin text-teal-500" size={32} />
          <p className="text-gray-400 text-sm">Cargando tu agenda...</p>
        </div>
      </div>
    );
  }

  return (
    // Pinned split layout: the shell owns the whole viewport at every size (a
    // definite height is what lets the month rows divide space evenly). At lg+
    // it splits into calendar + independently scrolling sidebar. Below lg the
    // columns stack and the workspace itself scrolls: the calendar keeps its
    // natural height instead of shrinking, and the sidebar flows underneath.
    <div className="flex h-[100dvh] w-full flex-col gap-3 overflow-hidden bg-[#0a0f1d] px-3 pb-3 pt-3 sm:px-5 sm:pb-5 sm:pt-5">
      {queryError ? (
        <div className="flex-none rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          No se pudieron cargar algunos datos del calendario. Reintentando…
        </div>
      ) : null}

      {/* Top bar (fixed height): count + Nueva cita + panel toggle. */}
      <header className="w-full flex-none">
        <div className="flex items-center justify-between gap-2">
          <p className="hidden text-sm text-gray-500 sm:block">
            {events.length} {events.length === 1 ? 'cita' : 'citas'}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={openNewEvent}
              className={cn(
                btnPrimary,
                'min-h-10 rounded-full'
              )}
            >
              <Plus size={16} /> <span className="hidden sm:inline">Nueva cita</span>
            </button>
            <button
              onClick={() => setSidebarOpen((open) => !open)}
              className={cn(btnSecondary, 'hidden min-h-10 lg:inline-flex')}
              title={sidebarOpen ? 'Ocultar panel lateral' : 'Mostrar panel lateral'}
              aria-label={sidebarOpen ? 'Ocultar panel lateral' : 'Mostrar panel lateral'}
            >
              {sidebarOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
          </div>
        </div>
      </header>

      {/* View switcher toolbar — Mes | Semana | Día | Agenda | Cumpleaños. */}
      <CalendarToolbar
        label={headerLabel(view, date)}
        locationName={activeLocation?.name}
        view={view}
        views={VIEWS}
        onNavigate={(action) => {
          if (action === 'TODAY') setDate(new Date());
          else if (action === 'PREV') setDate((d) => swipeStep(view, d, -1));
          else if (action === 'NEXT') setDate((d) => swipeStep(view, d, 1));
          else setDate(action);
        }}
        onView={(v) => setView(v)}
      />

      {/* Main workspace: pinned calendar + independently scrolling sidebar. */}
      <div className="flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto overflow-x-hidden lg:flex-row lg:overflow-hidden">
        {/* 1. Pinned calendar container — RbcCalendar's own card fills this.
            Below lg it must not shrink: flex-1 in this column would collapse it
            to 0 once the taller sidebar claims its content height. */}
        <main className="flex h-full min-w-0 flex-1 flex-col overflow-hidden max-lg:flex-none">
          <div
            className="flex min-h-0 w-full flex-1 flex-col overflow-hidden"
            onTouchStartCapture={onTouchStartCapture}
            onTouchMoveCapture={onTouchMoveCapture}
            onTouchEndCapture={onTouchEndCapture}
            onTouchCancelCapture={onTouchCancelCapture}
          >
            {view === 'birthdays' ? (
              <BirthdaysView
                dobEvents={dobEvents}
                monthKey={dateToDateStr(date).slice(0, 7)}
                onScheduleCita={openScheduleCita}
              />
            ) : (
              <RbcCalendar
                events={rbcEvents}
                date={date}
                view={view as View}
                onView={setView}
                onNavigate={setDate}
                onSelectSlot={handleSelectSlot}
                onSelectEvent={handleSelectEvent}
                onEventDrop={handleEventDrop}
                onEventResize={handleEventResize}
              />
            )}
          </div>
        </main>

        {/* 2. Independent scrolling sidebar. Mobile: stacked, page scrolls. lg+:
             fixed-width column that scrolls inside while the calendar stays put. */}
        <aside
          className={`custom-scrollbar w-full min-w-0 space-y-4 pr-1 lg:h-full lg:w-80 lg:flex-none lg:overflow-y-auto xl:w-96 ${
            sidebarOpen ? '' : 'lg:hidden'
          }`}
        >
          <div className="hidden lg:flex items-center justify-between">
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-200">Panel</p>
            <button
              onClick={() => setSidebarOpen(false)}
              className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 transition"
              title="Cerrar panel"
              aria-label="Cerrar panel"
            >
              <X size={18} />
            </button>
          </div>

          <DayDetail
            dateStr={selectedDate}
            events={events}
            onClose={() => setSelectedDate(null)}
            onEditEvent={handleDayDetailClick}
            onDuplicate={openDuplicateEvent}
            onAddEvent={openNewEvent}
          />

          <ReminderPanel
            reminders={reminders}
            eventReminders={eventReminders}
            onAdd={addReminder}
            onDismiss={dismissReminder}
            onDelete={deleteReminder}
            onDeleteEventReminder={deleteEventReminder}
          />

          <TaskPanel
            tasks={tasks}
            selectedDate={selectedDate}
            onAdd={addTask}
            onToggle={toggleTask}
            onDelete={deleteTask}
          />
        </aside>
      </div>

      <EventModal
        open={modalOpen}
        onClose={() => { setModalOpen(false); setEditingEvent(null); setDuplicateOf(null); }}
        dateStr={selectedDate}
        editingEvent={editingEvent}
        userId={userId}
        prefill={modalPrefill}
        duplicateOf={duplicateOf}
        onDuplicate={openDuplicateEvent}
        onSaved={invalidateForModal}
      />

      <EventDetailDrawer
        event={liveDrawerEvent}
        userId={userId}
        onClose={() => setDrawerEvent(null)}
        onEdit={openEditEvent}
        onDuplicate={openDuplicateEvent}
        onScheduleCita={openScheduleCita}
        onPrev={() => moveDrawerEvent(-1)}
        onNext={() => moveDrawerEvent(1)}
        position={drawerPosition.position}
        total={drawerPosition.total}
        onDeleted={() => {
          setDrawerEvent(null);
          invalidateForModal();
        }}
      />

      <ConflictOverrideDialog
        open={!!conflictOverride}
        busy={conflictBusy}
        message={conflictOverride?.message ?? ''}
        onCancel={() => setConflictOverride(null)}
        onConfirm={() => void confirmConflictOverride()}
      />
    </div>
  );
}