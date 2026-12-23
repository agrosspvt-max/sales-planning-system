"use client";

import { useViewState } from "@/features/navigation/history";
import { DealerName } from "@/features/dealers/dealer-name-ui";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Pencil, Ban, RotateCcw, Search } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatCell } from "@/lib/format";
import type { Paginated } from "@/lib/pagination";
import type { ResourceClientConfig } from "./config";
import { ResourceForm } from "./resource-form";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { L } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

type Row = Record<string, unknown> & { id: string; isActive?: boolean };

/** Pages named in the sidebar use its (editable) name. */
const TITLE_KEYS: Partial<Record<string, LabelKey>> = {
  dealers: "nav.dealer_directory", categories: "nav.categories", packSizes: "nav.pack_sizes", announcements: "nav.manage_announcements", settings: "nav.general_settings",
};

export function ResourcePage({
  config,
  canWrite,
  canEdit = canWrite,
  canDeactivate = canWrite,
}: {
  config: ResourceClientConfig;
  canWrite: boolean;
  canEdit?: boolean;
  canDeactivate?: boolean;
}) {
  const qc = useQueryClient();
  const [page, setPage] = useViewState("resource-page.page", 1);
  const [search, setSearch] = useViewState("resource-page.search", "");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [deactivateTarget, setDeactivateTarget] = useState<Row | null>(null);

  const queryKey = ["resource", config.key, page, search];
  const { data, isLoading } = useQuery<Paginated<Row>>({
    queryKey,
    queryFn: () =>
      api.get<Paginated<Row>>(
        `/api/resources/${config.key}?page=${page}&search=${encodeURIComponent(search)}`,
      ),
  });

  function invalidate() {
    qc.invalidateQueries({ queryKey: ["resource", config.key] });
    // Product Price List changes are live inputs to every planning calculation. Refresh any
    // currently open planning/report queries immediately, rather than waiting for navigation.
    if (config.key === "products") {
      qc.invalidateQueries({ queryKey: ["plan"] });
      qc.invalidateQueries({ queryKey: ["monthly-plan"] });
      qc.invalidateQueries({ queryKey: ["approved-monthly"] });
      qc.invalidateQueries({ queryKey: ["reports"] });
    }
  }

  const createMut = useMutation({
    mutationFn: (values: Record<string, string>) => api.post(`/api/resources/${config.key}`, values),
    onSuccess: invalidate,
  });
  const updateMut = useMutation({
    mutationFn: (vars: { id: string; values: Record<string, string> }) =>
      api.patch(`/api/resources/${config.key}/${vars.id}`, vars.values),
    onSuccess: invalidate,
  });
  const statusMut = useMutation({
    mutationFn: (vars: { id: string; isActive: boolean }) =>
      api.post(`/api/resources/${config.key}/${vars.id}/status`, { isActive: vars.isActive }),
    onSuccess: invalidate,
  });

  const items = data?.items ?? [];
  const colSpan = config.columns.length + 1;

  return (
    <div className="space-y-4">
      <PageHeader
        title={TITLE_KEYS[config.key] ? <L k={TITLE_KEYS[config.key]!} /> : config.label}
        subtitle={`Manage ${config.label.toLowerCase()}.`}
        actions={
          canWrite ? (
            <Button
              onClick={() => {
                setEditing(null);
                setFormOpen(true);
              }}
            >
              <Plus className="h-4 w-4" /> New {config.singular}
            </Button>
          ) : undefined
        }
      />

      <div className="relative max-w-sm">
        <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          className="pl-8"
          placeholder={config.searchPlaceholder}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </div>

      <div className="rounded-lg border bg-background">
        <Table numbered numberStart={(data ? (data.page - 1) * data.pageSize : 0) + 1}>
          <TableHeader>
            <TableRow>
              {config.columns.map((c) => (
                <TableHead key={c.key}>{c.label}</TableHead>
              ))}
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={colSpan}>
                    <Skeleton className="h-6 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : items.length === 0 ? (
              <TableRow>
                <TableCell colSpan={colSpan} className="py-10 text-center text-muted-foreground">
                  No {config.label.toLowerCase()} found.
                </TableCell>
              </TableRow>
            ) : (
              items.map((row) => {
                const active = row.isActive !== false;
                return (
                  <TableRow key={row.id} data-dealer-id={config.key === "dealers" ? row.id : undefined} className={active ? "" : "opacity-60"}>
                    {config.columns.map((c) => {
                      const p = config.profile;
                      const isProfileCell =
                        p?.column === c.key &&
                        (!p.onlyWhen || row[p.onlyWhen.field] === p.onlyWhen.equals);
                      return (
                        <TableCell key={c.key}>
                          {c.format === "boolean" ? (
                            <Badge variant={row[c.key] ? "success" : "muted"}>
                              {formatCell(row[c.key], c.format)}
                            </Badge>
                          ) : isProfileCell ? (
                            <Link href={`${p!.base}/${row.id}`} className="font-medium text-primary hover:underline">
                              {config.key === "dealers" ? <DealerName id={row.id} name={String(row[c.key])} /> : formatCell(row[c.key], c.format)}
                            </Link>
                          ) : (
                            formatCell(row[c.key], c.format)
                          )}
                        </TableCell>
                      );
                    })}
                    <TableCell className="text-right">
                      {(canEdit || canDeactivate) && (
                        <div className="flex justify-end gap-1">
                          {canEdit && <Button
                            variant="ghost"
                            size="sm"
                            title="Edit"
                            onClick={() => {
                              setEditing(row);
                              setFormOpen(true);
                            }}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>}
                          {canDeactivate && config.softDelete &&
                            (active ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Deactivate"
                                onClick={() => setDeactivateTarget(row)}
                              >
                                <Ban className="h-4 w-4 text-destructive" />
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                title="Reactivate"
                                onClick={() => statusMut.mutate({ id: row.id, isActive: true })}
                              >
                                <RotateCcw className="h-4 w-4" />
                              </Button>
                            ))}
                        </div>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">
            Page {data.page} of {data.totalPages} · {data.total} total
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={page >= data.totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      <ResourceForm
        config={config}
        open={formOpen}
        onOpenChange={setFormOpen}
        initial={editing}
        onSubmit={async (values) => {
          if (editing) await updateMut.mutateAsync({ id: editing.id, values });
          else await createMut.mutateAsync(values);
        }}
      />

      <ConfirmDialog
        open={deactivateTarget !== null}
        onOpenChange={(o) => !o && setDeactivateTarget(null)}
        title={`Deactivate ${config.singular.toLowerCase()}?`}
        description={`This ${config.singular.toLowerCase()} will be hidden from new records but preserved in history. You can reactivate it later.`}
        confirmLabel="Deactivate"
        destructive
        onConfirm={() => {
          if (deactivateTarget) statusMut.mutate({ id: deactivateTarget.id, isActive: false });
        }}
      />
    </div>
  );
}
