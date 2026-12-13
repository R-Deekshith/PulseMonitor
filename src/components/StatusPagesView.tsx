import { useState } from 'react';
import { Check, Copy, ExternalLink, Globe, Plus, Trash2, X } from 'lucide-react';
import type { Monitor, StatusPageConfig } from '../types/pulsemonitor.ts';

interface StatusPagesViewProps {
  pages: StatusPageConfig[];
  monitors: Monitor[];
  onSavePage: (input: {
    existingId?: string;
    previousSlug?: string;
    slug: string;
    title: string;
    description: string;
    monitorIds: string[];
    isPublished: boolean;
  }) => Promise<void>;
  onDeletePage: (page: StatusPageConfig) => Promise<void>;
  onOpenPublicSlug: (slug: string) => void;
}

export function StatusPagesView({
  pages,
  monitors,
  onSavePage,
  onDeletePage,
  onOpenPublicSlug,
}: StatusPagesViewProps) {
  const [showModal, setShowModal] = useState(false);
  const [editingPage, setEditingPage] = useState<StatusPageConfig | null>(null);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [isPublished, setIsPublished] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);

  const openCreate = () => {
    setEditingPage(null);
    setTitle('');
    setSlug('');
    setDescription('Live uptime and operational status for our public services.');
    setSelectedIds(monitors.slice(0, 5).map((m) => m.id));
    setIsPublished(true);
    setError(null);
    setShowModal(true);
  };

  const openEdit = (page: StatusPageConfig) => {
    setEditingPage(page);
    setTitle(page.title);
    setSlug(page.slug);
    setDescription(page.description);
    setSelectedIds(page.monitorIds);
    setIsPublished(page.isPublished);
    setError(null);
    setShowModal(true);
  };

  const toggleMonitorSelection = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((m) => m !== id) : [...prev, id].slice(0, 20),
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!title.trim()) {
      setError('Page title is required.');
      return;
    }
    if (!slug.trim()) {
      setError('URL slug is required.');
      return;
    }

    setSaving(true);
    try {
      await onSavePage({
        existingId: editingPage?.id,
        previousSlug: editingPage?.slug,
        slug: slug.trim().toLowerCase(),
        title: title.trim(),
        description: description.trim(),
        monitorIds: selectedIds,
        isPublished,
      });
      setShowModal(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save status page.');
    } finally {
      setSaving(false);
    }
  };

  const copyShareUrl = async (pageSlug: string) => {
    const shareUrl = `${window.location.origin}/?status=${encodeURIComponent(pageSlug)}`;
    await navigator.clipboard.writeText(shareUrl).catch(() => undefined);
    setCopiedSlug(pageSlug);
    setTimeout(() => setCopiedSlug(null), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900">Public Status Pages</h1>
          <p className="text-sm text-slate-600">
            Create shareable status pages exposing only chosen monitor names, health states, and incident summaries.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Create Status Page</span>
        </button>
      </div>

      {pages.length === 0 ? (
        <div className="border border-slate-200 bg-white rounded-xl p-12 text-center">
          <Globe className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h2 className="font-display text-base font-semibold text-slate-900 mb-1">
            No public status pages yet
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto mb-6">
            Publish a status page to share live uptime and recent incidents with your customers via a clean public URL.
          </p>
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create First Status Page</span>
          </button>
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-6">
          {pages.map((page) => (
            <div key={page.id} className="border border-slate-200 bg-white rounded-xl p-6 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-3 mb-2">
                  <div>
                    <h2 className="font-display text-lg font-semibold text-slate-900">{page.title}</h2>
                    <div className="flex items-center gap-2 text-xs text-slate-500 mt-0.5">
                      <span className={page.isPublished ? 'text-emerald-700 font-medium' : 'text-slate-500 font-medium'}>
                        {page.isPublished ? 'Published' : 'Unpublished Draft'}
                      </span>
                      <span aria-hidden="true">&middot;</span>
                      <span className="tabular-nums">{page.monitorIds.length} monitors selected</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    title="Delete status page"
                    onClick={() => onDeletePage(page)}
                    className="p-1.5 text-slate-400 hover:text-red-700 rounded hover:bg-red-50 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>

                {page.description && (
                  <p className="text-sm text-slate-600 mt-2 mb-4">{page.description}</p>
                )}

                <div className="font-mono text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 mb-5 truncate">
                  {window.location.origin}/?status={page.slug}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openEdit(page)}
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    Configure
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onSavePage({
                        existingId: page.id,
                        previousSlug: page.slug,
                        slug: page.slug,
                        title: page.title,
                        description: page.description,
                        monitorIds: page.monitorIds,
                        isPublished: !page.isPublished,
                      })
                    }
                    className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    {page.isPublished ? 'Unpublish' : 'Publish'}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyShareUrl(page.slug)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                  >
                    {copiedSlug === page.slug ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSlug === page.slug ? 'Copied' : 'Copy Link'}</span>
                  </button>
                  {page.isPublished && (
                    <button
                      type="button"
                      onClick={() => onOpenPublicSlug(page.slug)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 cursor-pointer"
                    >
                      <span>View Live</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Status Page Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-6">
            <div className="flex items-center justify-between mb-5">
              <h2 className="font-display text-lg font-bold text-slate-900">
                {editingPage ? 'Edit Status Page' : 'Create Public Status Page'}
              </h2>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {error && (
              <div className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Page Title</label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (!editingPage && !slug) {
                      setSlug(
                        e.target.value
                          .toLowerCase()
                          .replace(/[^a-z0-9]+/g, '-')
                          .replace(/^-+|-+$/g, '')
                          .slice(0, 40),
                      );
                    }
                  }}
                  placeholder="e.g. Acme Cloud Service Status"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Public URL Slug (lowercase letters, numbers, hyphens)
                </label>
                <input
                  type="text"
                  required
                  maxLength={64}
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))}
                  placeholder="acme-status"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  maxLength={400}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-2">
                  Select Monitors to Display
                </label>
                {monitors.length === 0 ? (
                  <p className="text-xs text-slate-500">Add monitors first before linking them here.</p>
                ) : (
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-44 overflow-y-auto">
                    {monitors.map((mon) => (
                      <label key={mon.id} className="flex items-center gap-3 px-3 py-2.5 text-sm cursor-pointer hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(mon.id)}
                          onChange={() => toggleMonitorSelection(mon.id)}
                          className="rounded border-slate-300 text-blue-700"
                        />
                        <span className="text-slate-900 font-medium truncate">{mon.name}</span>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isPublished}
                  onChange={(e) => setIsPublished(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700"
                />
                <span>Publish page immediately at public URL</span>
              </label>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Saving...' : 'Save Status Page'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
