import { NextRequest, NextResponse } from 'next/server';
import { createServerServiceClient } from '@/lib/supabase/server';
import { authorizeCalendar } from '@/lib/calendarAuth';
import { calendarAliasIds } from '@/lib/calendarDevBridge';
import { CLINIC_TIME_ZONE, clinicWallClockTimestamp, formatClock12 } from '@/calendario/timezone';
import {
  findDentistConflicts,
  dentistConflictMessage,
  findInviteeConflicts,
  inviteeConflictMessage,
  filterConflictCheckableIds,
} from '@/lib/dentistAvailability';
import type { DentistConflict } from '@/lib/dentistAvailability';
import { getActiveClinicLocationForUser, getClinicLocationById } from '@/lib/server/clinicLocation';
import {
  getActiveClinicCubicles,
  getCubicleLabel,
  resolveCubicleForLocation,
} from '@/lib/clinicCubicles';

export const runtime = 'nodejs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeStoredCubiculo(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Strip stray `:ss` (browser time inputs / legacy rows) → `HH:MM`, else blank. */
function normalizeStoredTime(t?: string | null): string {
  const [h = '', m = ''] = (t ?? '').split(':');
  const hh = h.trim().padStart(2, '0');
  const mm = m.slice(0, 2) || '00';
  const valid = /^\d{2}$/.test(hh) && Number(hh) <= 23 && /^\d{2}$/.test(mm) && Number(mm) <= 59;
  return valid ? `${hh}:${mm}` : '';
}

interface CubicleConflictResult {
  hasConflict: boolean;
  conflictingEvent?: any;
  otherCubiculoFree: boolean;
  suggestedCubiculo: number | null;
}

function overlaps(startTime: string, endTime: string, eventStart: string, eventEnd: string): boolean {
  return eventStart < endTime && eventEnd > startTime;
}

/** Check for cubicle conflicts on a given date/time within one clinic branch. */
async function checkCubiculoConflict(
  supabase: ReturnType<typeof createServerServiceClient>,
  params: {
    cubiculo: number;
    date: string;
    startTime: string;
    endTime: string;
    locationId: string | null;
    cubiclesRaw: unknown;
    excludeEventId?: number;
  }
): Promise<CubicleConflictResult> {
  const { cubiculo, date, startTime, endTime, locationId, cubiclesRaw, excludeEventId } = params;

  let query = supabase
    .from('events')
    .select('id, patient_name, dentist, start_time, end_time, cubiculo, status')
    .eq('cubiculo', cubiculo)
    .eq('date', date)
    .neq('status', 'cancelled');

  query = locationId ? query.eq('location_id', locationId) : query.is('location_id', null);
  if (excludeEventId) query = query.neq('id', excludeEventId);

  const { data: events, error } = await query;
  if (error) throw error;

  for (const event of events || []) {
    const eventStart = normalizeStoredTime(event.start_time);
    const eventEnd = normalizeStoredTime(event.end_time);
    if (!overlaps(startTime, endTime, eventStart, eventEnd)) continue;

    let suggestedCubiculo: number | null = null;
    const candidates = getActiveClinicCubicles(cubiclesRaw).filter((c) => c.id !== cubiculo);
    for (const candidate of candidates) {
      let candidateQuery = supabase
        .from('events')
        .select('id, start_time, end_time')
        .eq('cubiculo', candidate.id)
        .eq('date', date)
        .neq('status', 'cancelled');
      candidateQuery = locationId
        ? candidateQuery.eq('location_id', locationId)
        : candidateQuery.is('location_id', null);
      if (excludeEventId) candidateQuery = candidateQuery.neq('id', excludeEventId);

      const { data: otherEvents, error: otherError } = await candidateQuery;
      if (otherError) throw otherError;

      const busy = (otherEvents || []).some((otherEvent) =>
        overlaps(
          startTime,
          endTime,
          normalizeStoredTime(otherEvent.start_time),
          normalizeStoredTime(otherEvent.end_time)
        )
      );
      if (!busy) {
        suggestedCubiculo = candidate.id;
        break;
      }
    }

    return {
      hasConflict: true,
      conflictingEvent: event,
      otherCubiculoFree: suggestedCubiculo !== null,
      suggestedCubiculo,
    };
  }

  return { hasConflict: false, otherCubiculoFree: true, suggestedCubiculo: null };
}

function cubiculoConflictBody(
  cubiculo: number,
  result: CubicleConflictResult,
  cubiclesRaw: unknown
): { message: string; conflict: Record<string, unknown> } {
  const conflictEvent = result.conflictingEvent;
  const cubicleName = getCubicleLabel(cubiclesRaw, cubiculo) || `Cubículo ${cubiculo}`;
  const suggestedName =
    result.suggestedCubiculo !== null
      ? getCubicleLabel(cubiclesRaw, result.suggestedCubiculo) || `Cubículo ${result.suggestedCubiculo}`
      : null;
  const message =
    `El ${cubicleName} ya está ocupado de ${formatClock12(conflictEvent.start_time)} a ` +
    `${formatClock12(conflictEvent.end_time)} por ${conflictEvent.patient_name || 'un paciente'}` +
    `${conflictEvent.dentist ? ` (${conflictEvent.dentist})` : ''}.` +
    (suggestedName
      ? ` ${suggestedName} está libre en ese horario.`
      : ' No hay otro cubículo libre en ese horario.');
  return {
    message,
    conflict: {
      cubiculo,
      cubicleName,
      conflictingEvent: conflictEvent,
      otherCubiculoFree: result.otherCubiculoFree,
      suggestedCubiculo: result.suggestedCubiculo,
      suggestedCubicleName: suggestedName,
    },
  };
}

async function resolveLocationForEventRequest(userId: string, rawLocationId: unknown) {
  const id = typeof rawLocationId === 'string' ? rawLocationId.trim() : '';
  if (id) {
    if (!UUID_RE.test(id)) throw new ApiValidationError('location_id inválido');
    const location = await getClinicLocationById(id);
    if (!location) throw new ApiValidationError('La clínica seleccionada no existe');
    return location;
  }
  return getActiveClinicLocationForUser(userId);
}

class ApiValidationError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ApiValidationError';
  }
}

class CubiculoConflictError extends Error {
  status = 409;
  conflictingEvent: any;
  otherCubiculoFree: boolean;
  constructor(message: string, conflictingEvent: any, otherCubiculoFree: boolean) {
    super(message);
    this.name = 'CubiculoConflictError';
    this.conflictingEvent = conflictingEvent;
    this.otherCubiculoFree = otherCubiculoFree;
  }
}

export async function GET(req: NextRequest) {
  const authz = await authorizeCalendar();
  if ('response' in authz) return authz.response;
  const { userId } = authz;

  const { searchParams } = new URL(req.url);
  const dateFrom = searchParams.get('date_from');
  const dateTo = searchParams.get('date_to');
  if (dateFrom && !DATE_RE.test(dateFrom)) {
    return NextResponse.json({ error: 'date_from must be YYYY-MM-DD' }, { status: 400 });
  }
  if (dateTo && !DATE_RE.test(dateTo)) {
    return NextResponse.json({ error: 'date_to must be YYYY-MM-DD' }, { status: 400 });
  }
  const locationIdParam = (searchParams.get('location_id') || '').trim();
  if (locationIdParam && !UUID_RE.test(locationIdParam)) {
    return NextResponse.json({ error: 'location_id inválido' }, { status: 400 });
  }

  try {
    const supabase = createServerServiceClient();
    const locationFilter = locationIdParam || (await getActiveClinicLocationForUser(userId)).id || null;
    // Visible events = owned OR invited (matches the `events` RLS predicate and the
    // realtime `event_invitees` binding, so invitee calendars actually populate).
    const aliasIds = calendarAliasIds(userId);
    const { data: inviteeRows } = await supabase
      .from('event_invitees')
      .select('event_id')
      .in('user_id', aliasIds);
    const inviteeEventIds = (inviteeRows ?? [])
      .map((r) => Number(r.event_id))
      .filter((n) => Number.isFinite(n));

    // `or` group: owned events are scoped to the active clinic branch, while
    // invited events stay visible across branches so an invitee from another
    // location sees the event in their calendar. Filtering the whole query by
    // location here would hide cross-location invitations.
    const orParts: string[] = [];
    if (locationFilter) {
      orParts.push(
        `and(user_id.in.(${aliasIds.join(',')}),location_id.eq.${locationFilter})`
      );
    } else {
      orParts.push(`user_id.in.(${aliasIds.join(',')})`);
    }
    if (inviteeEventIds.length > 0) {
      orParts.push(`id.in.(${inviteeEventIds.join(',')})`);
    }
    let query = supabase.from('events').select('*').or(orParts.join(','));

    if (dateFrom) query = query.gte('date', dateFrom);
    if (dateTo) query = query.lte('date', dateTo);

    const { data, error: dbError } = await query
      .order('date', { ascending: true })
      .order('start_time', { ascending: true });

    if (dbError) throw dbError;
    return NextResponse.json(data || []);
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const authz = await authorizeCalendar();
  if ('response' in authz) return authz.response;
  const { userId } = authz;

  try {
    const body = await req.json();
    const {
      title,
      patient_name,
      color,
      notes,
      description,
      location,
      cubiculo,
      event_type,
      status,
      priority,
      reminder_minutes,
      patient_id,
      procedure,
      dentist,
      phone,
      phone_country,
    } = body;

    const supabase = createServerServiceClient();
    const clinicLocation = await resolveLocationForEventRequest(userId, body.location_id);
    const cubiculoResolution = resolveCubicleForLocation(clinicLocation.cubicles, cubiculo, {
      autoAssignSingle: true,
    });
    if (!cubiculoResolution.ok) throw new ApiValidationError(cubiculoResolution.error || 'cubiculo inválido');
    const normalizedCubiculo = cubiculoResolution.cubiculo;
    const eventLocationId = clinicLocation.id || null;

    // Server-side dentist availability (A may not see B's private calendar).
    // Refuse with 409 + DENTIST_CONFLICT unless `force_conflict` overrides it.
    const forceConflicts = !!body.force_conflict;
    const effectiveDate = body.date || (() => {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: CLINIC_TIME_ZONE,
        year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date());
      const v = (t: string) => parts.find(p => p.type === t)?.value || '';
      return `${v('year')}-${v('month')}-${v('day')}`;
    })();
    const effectiveStart = normalizeStoredTime(body.start_time) || '09:00';
    const effectiveEnd = normalizeStoredTime(body.end_time) || '09:30';
    const dentistName = (body.dentist || '').trim();
    let dentistConflicts: DentistConflict[] = [];
    if (dentistName && !forceConflicts) {
      dentistConflicts = await findDentistConflicts(
        supabase, dentistName, effectiveDate, effectiveStart, effectiveEnd
      );
      if (dentistConflicts.length > 0) {
        return NextResponse.json(
          {
            error: dentistConflictMessage(dentistName),
            code: 'DENTIST_CONFLICT',
            conflicts: dentistConflicts,
          },
          { status: 409 }
        );
      }
    }

    // Cubicle conflict detection (scoped to this clinic branch)
    if (normalizedCubiculo && !forceConflicts) {
      const cubiculoConflict = await checkCubiculoConflict(supabase, {
        cubiculo: normalizedCubiculo,
        date: effectiveDate,
        startTime: effectiveStart,
        endTime: effectiveEnd,
        locationId: eventLocationId,
        cubiclesRaw: clinicLocation.cubicles,
      });
      if (cubiculoConflict.hasConflict) {
        const { message, conflict } = cubiculoConflictBody(
          normalizedCubiculo,
          cubiculoConflict,
          clinicLocation.cubicles
        );
        return NextResponse.json(
          { error: message, code: 'CUBICULO_CONFLICT', conflict },
          { status: 409 }
        );
      }
    }

    const baseInsert: Record<string, unknown> = {
      user_id: userId,
      title: title || `Appointment - ${patient_name}`,
      patient_name: patient_name || '',
      date: effectiveDate,
      start_time: effectiveStart,
      end_time: effectiveEnd,
      color: color || '#0d9488',
      notes: notes || '',
    };

    baseInsert.description = description || '';
    baseInsert.location = location || '';
    baseInsert.location_id = eventLocationId;
    baseInsert.cubiculo = normalizedCubiculo;
    baseInsert.event_type = event_type || 'appointment';
    baseInsert.status = status || 'scheduled';
    baseInsert.priority = priority || 'medium';
    baseInsert.reminder_minutes = reminder_minutes ?? 30;
    baseInsert.patient_id = patient_id || null;
    baseInsert.procedure = procedure || '';
    baseInsert.dentist = dentist || '';
    baseInsert.phone = phone || '';
    baseInsert.phone_country = phone_country || '504';

    const { data, error: dbError } = await supabase
      .from('events')
      .insert(baseInsert)
      .select()
      .single();

    if (dbError) {
      return NextResponse.json(
        {
          error: dbError.message,
          code: dbError.code,
          details: dbError.details,
          hint: dbError.hint,
        },
        { status: 400 }
      );
    }
    return NextResponse.json(data, { status: 201 });
  } catch (err: any) {
    if (err instanceof ApiValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PUT(req: Request) {
  const authz = await authorizeCalendar();
  if ('response' in authz) return authz.response;
  const { userId } = authz;

  try {
    const body = await req.json();
    const { id: eventId, force_conflict, ...updates } = body;

    // Normalize times before any conflict/schedule logic runs (`HH:MM` only).
    if (updates.start_time !== undefined) {
      const n = normalizeStoredTime(updates.start_time);
      if (n) updates.start_time = n;
      else delete updates.start_time;
    }
    if (updates.end_time !== undefined) {
      const n = normalizeStoredTime(updates.end_time);
      if (n) updates.end_time = n;
      else delete updates.end_time;
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'location_id')) {
      const rawLocationId = updates.location_id;
      if (
        rawLocationId === null ||
        rawLocationId === undefined ||
        (typeof rawLocationId === 'string' && rawLocationId.trim() === '')
      ) {
        // Older clients / empty form value: keep the event's existing clinic.
        delete updates.location_id;
      } else if (typeof rawLocationId !== 'string' || !UUID_RE.test(rawLocationId.trim())) {
        throw new ApiValidationError('location_id inválido');
      } else {
        updates.location_id = rawLocationId.trim();
      }
    }

    const supabase = createServerServiceClient();

    // Owner-scoped read of the current row so we can detect a window/dentist
    // change below (notes-only edits must not retrigger the conflict gate).
    const { data: existing, error: fetchError } = await supabase
      .from('events')
      .select('*')
      .eq('id', eventId)
      .eq('user_id', userId)
      .maybeSingle();
    if (fetchError) throw fetchError;
    if (!existing) {
      return NextResponse.json(
        { error: 'Evento no encontrado o no tienes permiso para editarlo' },
        { status: 404 }
      );
    }

    const existingLocationId = (existing.location_id as string | null | undefined) ?? null;
    const requestedLocationId = typeof updates.location_id === 'string' ? updates.location_id : null;
    const effectiveLocationId = requestedLocationId ?? existingLocationId;
    const targetLocation = effectiveLocationId
      ? await getClinicLocationById(effectiveLocationId)
      : null;
    if (requestedLocationId && !targetLocation) {
      throw new ApiValidationError('La clínica seleccionada no existe');
    }
    if (requestedLocationId && targetLocation) {
      updates.location_id = targetLocation.id;
    }
    const newLocationId = targetLocation?.id ?? effectiveLocationId;
    const locationChanged = newLocationId !== existingLocationId;

    const existingCubiculo = normalizeStoredCubiculo(existing.cubiculo);
    let newCubiculo = existingCubiculo;
    if (Object.prototype.hasOwnProperty.call(updates, 'cubiculo')) {
      const cubiculoResolution = resolveCubicleForLocation(
        targetLocation?.cubicles,
        updates.cubiculo,
        { autoAssignSingle: true }
      );
      if (!cubiculoResolution.ok) throw new ApiValidationError(cubiculoResolution.error || 'cubiculo inválido');
      updates.cubiculo = cubiculoResolution.cubiculo;
      newCubiculo = cubiculoResolution.cubiculo;
    } else if (locationChanged) {
      const activeCubicles = getActiveClinicCubicles(targetLocation?.cubicles);
      if (newCubiculo !== null && !activeCubicles.some((c) => c.id === newCubiculo)) {
        const fallback = activeCubicles.length === 1 ? activeCubicles[0].id : null;
        updates.cubiculo = fallback;
        newCubiculo = fallback;
      }
    }

    // Only gate when the schedule-relevant fields actually move AND the event is
    // not being cancelled (cancelling frees the slot).
    const newDate = updates.date ?? existing.date;
    const newStart = updates.start_time ?? existing.start_time;
    const newEnd = updates.end_time ?? existing.end_time;
    const newDentist = ((updates.dentist ?? existing.dentist) || '').trim();
    const timeMoved =
      (updates.date !== undefined && updates.date !== existing.date) ||
      (updates.start_time !== undefined && updates.start_time !== existing.start_time) ||
      (updates.end_time !== undefined && updates.end_time !== existing.end_time);
    const dentistChanged =
      updates.dentist !== undefined && updates.dentist !== (existing.dentist || '');
    const scheduleMoved = timeMoved || dentistChanged;
    const cubiculoChanged =
      Object.prototype.hasOwnProperty.call(updates, 'cubiculo') &&
      newCubiculo !== existingCubiculo;
    const becomingCancelled = (updates.status ?? existing.status) === 'cancelled';

    // The event's invitees are booked too: the dentist check can't see B's own
    // private calendar, so any window/dentist move also asks each invitee's
    // schedule. Both gates share the `force_conflict` escape hatch.
    const { data: inviteeRows } = await supabase
      .from('event_invitees')
      .select('user_id')
      .eq('event_id', eventId);
    const inviteeIds = (inviteeRows || []).map((r) => r.user_id).filter(Boolean);

    if (scheduleMoved && !becomingCancelled && !force_conflict) {
      // Dentist conflict detection
      if (newDentist) {
        const dentistConflicts = await findDentistConflicts(
          supabase, newDentist, newDate, newStart, newEnd, Number(eventId)
        );
        if (dentistConflicts.length > 0) {
          return NextResponse.json(
            {
              error: dentistConflictMessage(newDentist),
              code: 'DENTIST_CONFLICT',
              conflicts: dentistConflicts,
            },
            { status: 409 }
          );
        }
      }

      // Invitee conflict detection
      if (inviteeIds.length > 0) {
        // admin / tech-support invitees bypass the invitee conflict gate
        const checkable = await filterConflictCheckableIds(supabase, inviteeIds);
        if (checkable.length > 0) {
          const inviteeConflicts = await findInviteeConflicts(
            supabase,
            checkable,
            newDate,
            newStart,
            newEnd,
            Number(eventId)
          );
          if (inviteeConflicts.length > 0) {
            return NextResponse.json(
              {
                error: inviteeConflictMessage(inviteeConflicts),
                code: 'INVITEE_CONFLICT',
                conflicts: inviteeConflicts,
              },
              { status: 409 }
            );
          }
        }
      }
    }

    // Cubicle conflicts are scoped to the event's clinic branch and are checked
    // whenever the time, dentist, cubicle or location changes.
    if (
      newCubiculo &&
      (timeMoved || dentistChanged || cubiculoChanged || locationChanged) &&
      !becomingCancelled &&
      !force_conflict
    ) {
      const cubiculoConflict = await checkCubiculoConflict(supabase, {
        cubiculo: newCubiculo,
        date: newDate,
        startTime: newStart,
        endTime: newEnd,
        locationId: newLocationId,
        cubiclesRaw: targetLocation?.cubicles,
        excludeEventId: Number(eventId),
      });
      if (cubiculoConflict.hasConflict) {
        const { message, conflict } = cubiculoConflictBody(
          newCubiculo,
          cubiculoConflict,
          targetLocation?.cubicles
        );
        return NextResponse.json(
          { error: message, code: 'CUBICULO_CONFLICT', conflict },
          { status: 409 }
        );
      }
    }

    const { data, error: dbError } = await supabase
      .from('events')
      .update({ ...updates })
      .eq('id', eventId)
      .eq('user_id', userId)
      .select()
      .single();

    if (dbError) {
      if (dbError.code === 'PGRST116') {
        return NextResponse.json(
          { error: 'Evento no encontrado o no tienes permiso para editarlo' },
          { status: 404 }
        );
      }
      return NextResponse.json(
        {
          error: dbError.message,
          code: dbError.code,
          details: dbError.details,
          hint: dbError.hint,
        },
        { status: 400 }
      );
    }
    // Best-effort realtime ping for invited calendars (C13): bumping the invitee
    // rows fires the invitee's `event_invitees` SSE binding → client invalidates →
    // refetches the (now invitee-inclusive) GET. Needs migration 20260909e for the
    // column; if it's not applied yet this call errors harmlessly and is swallowed.
    await supabase
      .from('event_invitees')
      .update({ updated_at: new Date().toISOString() })
      .eq('event_id', eventId);

    // Single reminder schedule — a moved window re-anchors every reminder to the
    // new start (event_start − minutes_before) and clears the sent flag so a
    // rescheduled cita reminds again from the correct instant.
    if (scheduleMoved && newDate && newStart) {
      const { data: reminderRows } = await supabase
        .from('event_reminders')
        .select('id, minutes_before')
        .eq('event_id', eventId);
      for (const r of reminderRows || []) {
        const anchor = clinicWallClockTimestamp(newDate, newStart);
        anchor.setMinutes(anchor.getMinutes() - (r.minutes_before ?? 0));
        await supabase
          .from('event_reminders')
          .update({ reminder_time: anchor.toISOString(), sent: false })
          .eq('id', r.id);
      }
    }

    return NextResponse.json(data);
  } catch (err: any) {
    if (err instanceof ApiValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  const authz = await authorizeCalendar();
  if ('response' in authz) return authz.response;
  const { userId } = authz;

  try {
    const body = await req.json();
    const { id } = body;

    const supabase = createServerServiceClient();
    const { data, error: dbError } = await supabase
      .from('events')
      .delete()
      .eq('id', id)
      .eq('user_id', userId)
      .select('id');

    if (dbError) throw dbError;
    if (!data || data.length === 0) {
      return NextResponse.json(
        { error: 'Evento no encontrado o no tienes permiso para eliminarlo' },
        { status: 404 }
      );
    }
    return NextResponse.json({ ok: true });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}