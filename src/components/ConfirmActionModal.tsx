import { AlertTriangle, Loader2, X } from 'lucide-react';

export interface ConfirmActionRequest {
  title: string;
  actionLabel: string;
  targetName: string;
  affectedCount: number;
  description: string;
  tone?: 'danger' | 'neutral';
  onConfirm: () => Promise<void>;
}

interface ConfirmActionModalProps {
  request: ConfirmActionRequest;
  isBusy: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}

export function ConfirmActionModal({
  request,
  isBusy,
  onConfirm,
  onCancel,
}: ConfirmActionModalProps) {
  const isDanger = request.tone === 'danger';

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={request.title}
    >
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-5 pb-safe shadow-2xl border border-[#E8E5DF] space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl ${
                isDanger ? 'bg-red-50 text-red-600' : 'bg-[#FAF2ED] text-[#D95D39]'
              }`}
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#141413]">{request.title}</h2>
              <p className="text-xs text-[#787670]">Xác nhận thao tác trên Google Drive</p>
            </div>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onCancel}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[#6B6A66] hover:bg-[#F1EFEA] disabled:opacity-40"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="rounded-2xl bg-[#FAF9F6] border border-[#EFECE6] p-3.5 space-y-1.5 text-xs sm:text-sm text-[#3C3B38]">
          <p>
            <span className="text-[#787670]">Thao tác:</span>{' '}
            <strong className="text-[#141413]">{request.actionLabel}</strong>
          </p>
          <p>
            <span className="text-[#787670]">Đối tượng:</span>{' '}
            <strong className="text-[#141413] break-words">{request.targetName}</strong>
          </p>
          <p>
            <span className="text-[#787670]">Số lượng ảnh hưởng:</span>{' '}
            <strong className="text-[#141413]">{request.affectedCount} mục</strong>
          </p>
          <p className="pt-1 text-xs text-[#6B6A66]">{request.description}</p>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={isBusy}
            onClick={onCancel}
            className="rounded-xl px-4 py-2.5 text-sm font-medium text-[#575652] hover:bg-[#F1EFEA] disabled:opacity-40"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void onConfirm()}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-50 ${
              isDanger ? 'bg-red-600 hover:bg-red-700' : 'bg-[#141413] hover:bg-[#2A2A28]'
            }`}
          >
            {isBusy && <Loader2 className="h-4 w-4 animate-spin" />}
            <span>Xác nhận</span>
          </button>
        </div>
      </div>
    </div>
  );
}
