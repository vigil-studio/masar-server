import type { Ctx } from '@/lib/auth';
import { listAttachments, type Entity } from '@/server/files';
import { ActionForm } from './ActionForm';
import { uploadAttachmentAction } from '@/app/actions/vehicles';

export async function Attachments({ ctx, entity, entityId, canUpload, t }: { ctx: Ctx; entity: Entity; entityId: number; canUpload: boolean; t: (a: string, e: string) => string }) {
  const list = await listAttachments(ctx, entity, entityId);
  return (
    <div>
      {list.length === 0 ? <p className="muted small">{t('لا توجد مرفقات.', 'No attachments.')}</p> : (
        <ul className="small" style={{ paddingInlineStart: 18, margin: '0 0 8px' }}>
          {list.map((a) => (
            <li key={a.id}>
              <a href={`/api/files/${a.id}`} target="_blank" rel="noopener">{a.fileName}</a> <span className="muted tiny">({Math.ceil(a.size / 1024)} KB)</span>
            </li>
          ))}
        </ul>
      )}
      {canUpload && (
        <ActionForm action={uploadAttachmentAction} submit={t('رفع', 'Upload')} submitClass="btn small">
          <input type="hidden" name="entity" value={entity} />
          <input type="hidden" name="entityId" value={entityId} />
          <input type="file" name="files" multiple accept="image/jpeg,image/png,image/webp,application/pdf" aria-label={t('ملفات', 'Files')} />
          <small className="muted tiny">{t('صور JPG/PNG/WEBP أو PDF، حتى 8 ميجابايت للملف.', 'JPG/PNG/WEBP images or PDF, up to 8 MB each.')}</small>
        </ActionForm>
      )}
    </div>
  );
}

const PHASE = { PICKUP: ['عند الاستلام', 'At pickup'], RETURN: ['مع طلب التسليم', 'With the return request'], EARLIER: ['سابقة للطلب الحالي', 'Before the current request'] } as const;
/** صور العهدة مجموعة حسب مناسبتها: المسؤول يراها قبل أن يعتمد التسليم */
export function HandoverPhotos({ list, t }: { list?: { id: number; phase: keyof typeof PHASE }[]; t: (a: string, e: string) => string }) {
  if (!list?.length) return null;
  return (
    <div className="small mt-s">
      {(['PICKUP', 'RETURN', 'EARLIER'] as const).filter((p) => list.some((x) => x.phase === p)).map((p) => (
        <div key={p} className="row"><span className="muted">{t('صور', 'Photos')} {t(PHASE[p][0], PHASE[p][1]).toLowerCase()}:</span>
          {list.filter((x) => x.phase === p).map((x, i) => <a key={x.id} className="link" href={`/api/files/${x.id}`} target="_blank" rel="noopener" aria-label={`${t('صورة', 'Photo')} ${i + 1}، ${t(PHASE[p][0], PHASE[p][1])}`}>{t('صورة', 'Photo')} {i + 1}</a>)}
        </div>
      ))}
    </div>
  );
}
