'use client';

import { AlertTriangle, Loader2, Box } from 'lucide-react';
import { btnPrimary, btnSecondary, btnGhost, glassOverlay } from '@/calendario/glass';
import { cn } from '@/lib/utils';
import { formatClock12 } from '@/calendario/timezone';

interface CubiculoConflict {
  cubiculo: number;
  cubicleName?: string;
  conflictingEvent: {
    patient_name: string;
    dentist?: string;
    start_time: string;
    end_time: string;
  };
  otherCubiculoFree: boolean;
  suggestedCubiculo: number | null;
  suggestedCubicleName?: string | null;
}

export default function CubicleConflictWarningModal({
  conflict,
  open,
  busy = false,
  onCancel,
  onSwitchAndSave,
  onSaveAnyway,
}: {
  conflict: CubiculoConflict | null;
  open: boolean;
  busy?: boolean;
  onCancel: () => void;
  onSwitchAndSave: () => void;
  onSaveAnyway: () => void;
}) {
  if (!open || !conflict) return null;

  const currentCubicleName = conflict.cubicleName || `Cubículo ${conflict.cubiculo}`;
  const suggestedCubicleName =
    conflict.suggestedCubicleName ||
    (conflict.suggestedCubiculo != null ? `Cubículo ${conflict.suggestedCubiculo}` : null);
  const conflictingEvent = conflict.conflictingEvent;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-md">
      <div className={cn(glassOverlay, 'w-full max-w-md p-6')}>
        <div className="mb-4 flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-400/40 bg-amber-400/15 text-amber-500 dark:text-amber-300">
            <AlertTriangle size={20} />
          </div>
          <div>
            <h3 className="text-lg font-bold text-slate-800 dark:text-slate-100">Conflicto de Cubículo</h3>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              El {currentCubicleName} ya está ocupado en ese horario.
            </p>
          </div>
        </div>

        <div className="mb-4 p-3 rounded-xl border border-slate-200/80 bg-slate-50/80 dark:border-white/[0.07] dark:bg-white/[0.03]">
          <div className="flex items-center gap-2 mb-2">
            <Box size={14} className="text-slate-400" />
            <span className="text-sm font-medium text-slate-700 dark:text-slate-200">
              Cita en conflicto: {conflictingEvent.patient_name || 'Paciente sin nombre'}
            </span>
          </div>
          <div className="space-y-1 text-sm text-slate-600 dark:text-slate-300 pl-6">
            <p>
              <span className="font-medium">Horario:</span>{' '}
              {formatClock12(conflictingEvent.start_time)} - {formatClock12(conflictingEvent.end_time)}
            </p>
            {conflictingEvent.dentist && (
              <p>
                <span className="font-medium">Doctor:</span> {conflictingEvent.dentist}
              </p>
            )}
            <p>
              <span className="font-medium">Cubículo:</span> {currentCubicleName}
            </p>
          </div>
        </div>

        <p className="mb-5 text-xs text-slate-400 dark:text-slate-500">
          {conflict.otherCubiculoFree && suggestedCubicleName
            ? `El ${suggestedCubicleName} está libre en ese horario. Puedes cambiar automáticamente y guardar.`
            : 'No hay otro cubículo libre en ese horario. Debes elegir otro horario o guardar de todos modos.'}
        </p>

        <div className="flex flex-col gap-2">
          {conflict.otherCubiculoFree && conflict.suggestedCubiculo && (
            <button
              onClick={onSwitchAndSave}
              disabled={busy}
              className={cn(
                btnPrimary,
                'border-teal-400/40 bg-teal-500/90 hover:bg-teal-500 dark:bg-teal-500/85 dark:hover:bg-teal-400/85'
              )}
            >
              {busy && <Loader2 className="animate-spin" size={16} />}
              {busy ? 'Cambiando y guardando…' : `Cambiar a ${suggestedCubicleName} y guardar`}
            </button>
          )}
          <button
            onClick={onSaveAnyway}
            disabled={busy}
            className={cn(btnSecondary, 'border-amber-400/40 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-500/10')}
          >
            {busy ? 'Guardando…' : `Guardar en ${currentCubicleName} de todos modos`}
          </button>
          <button
            onClick={onCancel}
            disabled={busy}
            className={btnGhost}
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
