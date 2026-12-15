'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, GitCompare, History } from 'lucide-react';
import { useState } from 'react';
import { inputClass } from '@/components/AppShell';
import { Badge, Button, ErrorNote, Spinner } from '@/components/ui/primitives';
import { toast } from '@/components/ui/Toast';
import { api, newId } from '@/lib/api';
import { canEdit, type BranchHead, type TripInfo } from '@/lib/trip';

interface RevItem {
  id: string;
  number: number;
  message: string;
  authorName: string;
  createdAt: string;
  parentIds: string[];
  changeTypes: string[];
}

/** Version history, restore-as-new-revision and branches (F07). */
export function HistoryPanel({
  tripId,
  info,
  head,
  branchId,
}: {
  tripId: string;
  info: TripInfo;
  head: BranchHead;
  branchId: string;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const [name, setName] = useState('');
  const revs = useQuery({
    queryKey: ['revisions', tripId, branchId],
    queryFn: () =>
      api<{ items: RevItem[] }>(`/api/v1/trips/${tripId}/branches/${branchId}/revisions`),
  });
  const restore = useMutation({
    mutationFn: (revisionId: string) =>
      api(`/api/v1/trips/${tripId}/branches/${branchId}/restore`, {
        method: 'POST',
        json: { revisionId, baseRevision: head.revision.number, requestId: newId('restore') },
      }),
    onSuccess: () => {
      toast('Restored as a new revision — nothing was deleted.', 'ok');
      void qc.invalidateQueries({ queryKey: ['branch', tripId] });
      void qc.invalidateQueries({ queryKey: ['revisions', tripId] });
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const branch = useMutation({
    mutationFn: () =>
      api<{ branchId: string }>(`/api/v1/trips/${tripId}/branches`, {
        method: 'POST',
        json: { name, fromRevisionId: head.revision.id },
      }),
    onSuccess: (r) => {
      setName('');
      void qc.invalidateQueries({ queryKey: ['trip', tripId] });
      router.push(`/trips/${tripId}?branch=${r.branchId}`);
    },
    onError: (e: Error) => toast(e.message, 'risk'),
  });
  const editable = canEdit(info.me.role);
  const main = info.branches.find((b) => b.kind === 'main');

  return (
    <div className="space-y-6 text-sm">
      <section aria-labelledby="branches-h">
        <h3
          id="branches-h"
          className="mb-2 flex items-center gap-2 font-display text-base font-semibold"
        >
          <GitBranch className="size-4 text-saffron" /> Plans
        </h3>
        <ul className="space-y-1.5">
          {info.branches.map((b) => (
            <li
              key={b.id}
              className={`flex items-center gap-2 rounded-xl px-3 py-2 ${b.id === branchId ? 'bg-saffron/15' : 'bg-white/5'}`}
            >
              <Link
                href={`/trips/${tripId}?branch=${b.id}`}
                className="flex-1 font-medium hover:text-saffron"
                aria-current={b.id === branchId ? 'page' : undefined}
              >
                {b.name}
              </Link>
              <Badge>{b.kind}</Badge>
              <span className="font-mono text-xs text-ink-400">r{b.headRevision}</span>
              {info.trip.finalBranchId === b.id && <Badge tone="ok">final</Badge>}
            </li>
          ))}
        </ul>
        {main && info.branches.length > 1 && (
          <Link
            href={`/trips/${tripId}/compare?a=${main.id}&b=${branchId === main.id ? info.branches.find((b) => b.id !== main.id)!.id : branchId}`}
            className="mt-2 inline-flex h-9 items-center gap-1.5 rounded-pill bg-white/10 px-3 text-sm font-semibold hover:bg-white/20"
          >
            <GitCompare className="size-4" /> Compare and merge
          </Link>
        )}
        {editable && (
          <form
            className="mt-3 flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim()) branch.mutate();
            }}
          >
            <label htmlFor="br-name" className="sr-only">
              New alternative name
            </label>
            <input
              id="br-name"
              className={inputClass}
              placeholder="Budget, Relaxed, Adventure…"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={60}
            />
            <Button type="submit" variant="secondary" busy={branch.isPending}>
              Branch
            </Button>
          </form>
        )}
      </section>

      <section aria-labelledby="history-h">
        <h3
          id="history-h"
          className="mb-2 flex items-center gap-2 font-display text-base font-semibold"
        >
          <History className="size-4 text-sky" /> History of “{head.branch.name}”
        </h3>
        {revs.isLoading && <Spinner />}
        {revs.error && <ErrorNote error={revs.error} onRetry={() => revs.refetch()} />}
        <ol className="space-y-1.5">
          {revs.data?.items.map((r) => (
            <li key={r.id} className="rounded-xl bg-white/5 px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-saffron">r{r.number}</span>
                <span className="flex-1 truncate">{r.message || r.changeTypes.join(', ')}</span>
                {r.parentIds.length > 1 && <Badge tone="warn">merge</Badge>}
                {r.number === head.revision.number ? (
                  <Badge tone="ok">current</Badge>
                ) : (
                  editable && (
                    <Button
                      size="sm"
                      variant="ghost"
                      busy={restore.isPending && restore.variables === r.id}
                      onClick={() =>
                        window.confirm(
                          `Restore revision ${r.number}? This creates a new revision; history is kept.`,
                        ) && restore.mutate(r.id)
                      }
                    >
                      Restore
                    </Button>
                  )
                )}
              </div>
              <p className="text-xs text-ink-400">
                {r.authorName} · {new Date(r.createdAt).toLocaleString('en-IN')}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
