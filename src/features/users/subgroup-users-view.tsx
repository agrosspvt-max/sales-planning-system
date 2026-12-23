"use client";

import { useViewState } from "@/features/navigation/history";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Plus, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAdminPermission } from "@/features/accounts/permission-ui";
import { api } from "@/lib/api-client";
import type { createUserSubgroup, getUserSubgroup, listUserSubgroups } from "./subgroup-users.server";
import type { listOfficers } from "./service.server";

type Subgroup = Awaited<ReturnType<typeof createUserSubgroup>>;
type SubgroupList = Awaited<ReturnType<typeof listUserSubgroups>>;
type SubgroupDetail = Awaited<ReturnType<typeof getUserSubgroup>>;
type Member = SubgroupDetail["memberships"][number]["user"];
type Officer = Awaited<ReturnType<typeof listOfficers>>[number];

const subgroupsUrl = "/api/users/subgroups";
const subgroupsKey = ["user-subgroups"] as const;
const subgroupUrl = (id: string) => `${subgroupsUrl}/${id}`;

function SubgroupEmpty({ children }: { children: string }) {
  return <p className="rounded-md border bg-background px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export function SubgroupUsersView() {
  const [subgroupId, setSubgroupId] = useViewState<string | null>("subgroup-users-view.subgroupId", null, "panel");
  const [stateId, setStateId] = useViewState("subgroup-users-view.stateId", "");
  const [search, setSearch] = useViewState("subgroup-users-view.search", "");
  const [creating, setCreating] = useState(false);
  const canCreate = useAdminPermission("users", "create");
  const subgroups = useQuery({
    queryKey: subgroupsKey,
    queryFn: () => api.get<SubgroupList>(subgroupsUrl),
  });
  const rows = subgroups.data ?? [];
  const states = Array.from(new Map(rows.map(({ group }) => [group.id, group])).values());
  const query = search.trim().toLowerCase();
  const shown = rows.filter(({ name, group }) =>
    (!stateId || group.id === stateId) && name.toLowerCase().includes(query),
  );

  if (subgroupId) return <SubgroupRoster key={subgroupId} subgroupId={subgroupId} onBack={() => setSubgroupId(null)} />;

  return (
    <section aria-label="Subgroups" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Filter subgroups by state"
          className="w-full sm:w-44"
          placeholder="All States"
          options={states.map(({ id, name }) => ({ value: id, label: name }))}
          value={stateId}
          onChange={(event) => setStateId(event.target.value)}
        />
        <Input
          aria-label="Search subgroups"
          className="w-full sm:w-64"
          type="search"
          placeholder="Search subgroups…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {canCreate && (
          <Button className="sm:ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Create Subgroup
          </Button>
        )}
      </div>

      {subgroups.isPending ? <Skeleton className="h-24 w-full" /> : subgroups.isError ? (
        <p role="alert" className="text-sm text-destructive">{subgroups.error.message}</p>
      ) : shown.length === 0 ? (
        <SubgroupEmpty>{rows.length ? "No subgroups match these filters." : "No subgroups yet."}</SubgroupEmpty>
      ) : (
        <div className="rounded-md border bg-background">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Subgroup</TableHead>
                <TableHead scope="col">State</TableHead>
                <TableHead scope="col" className="text-right">Users</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((subgroup) => (
                <TableRow key={subgroup.id}>
                  <TableCell>
                    <Button variant="link" className="h-auto p-0 text-left whitespace-normal" onClick={() => setSubgroupId(subgroup.id)}>
                      {subgroup.name} <ChevronRight className="h-4 w-4 shrink-0" />
                    </Button>
                  </TableCell>
                  <TableCell>{subgroup.group.name}</TableCell>
                  <TableCell className="text-right tabular-nums">{subgroup._count.memberships}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {creating && <CreateSubgroupDialog defaultState={stateId} onClose={() => setCreating(false)} onCreate={(subgroup) => {
        setCreating(false);
        setStateId(subgroup.group.id);
        setSearch("");
        setSubgroupId(subgroup.id);
      }} />}
    </section>
  );
}

function CreateSubgroupDialog({ defaultState, onClose, onCreate }: {
  defaultState: string;
  onClose: () => void;
  onCreate: (subgroup: Subgroup) => void;
}) {
  const qc = useQueryClient();
  const [stateId, setStateId] = useState(defaultState);
  const [name, setName] = useState("");
  const states = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<Subgroup["group"][]>("/api/groups"),
  });
  const create = useMutation({
    mutationFn: () => api.post<Subgroup>(subgroupsUrl, { groupId: stateId, name }),
    onSuccess: (subgroup) => {
      void qc.invalidateQueries({ queryKey: subgroupsKey });
      onCreate(subgroup);
    },
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create Subgroup</DialogTitle>
          <DialogDescription>Choose a state and enter the subgroup name.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="subgroup-state">State</Label>
            <NativeSelect
              id="subgroup-state"
              required
              value={stateId}
              placeholder={states.isPending ? "Loading states…" : "Select a state"}
              options={(states.data ?? []).map(({ id, name }) => ({ value: id, label: name }))}
              disabled={states.isPending || create.isPending}
              onChange={(event) => setStateId(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="subgroup-name">Subgroup name</Label>
            <Input id="subgroup-name" required value={name} maxLength={120}
              onChange={(event) => setName(event.target.value)} disabled={create.isPending} />
          </div>
          {states.isError && <p role="alert" className="text-sm text-destructive">{states.error.message}</p>}
          {create.isError && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || !states.data || !stateId || !name.trim()}>
              {create.isPending ? "Creating…" : "Create Subgroup"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SubgroupRoster({ subgroupId, onBack }: { subgroupId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const canUpdate = useAdminPermission("users", "update");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const detail = useQuery({
    queryKey: [...subgroupsKey, subgroupId],
    queryFn: () => api.get<SubgroupDetail>(subgroupUrl(subgroupId)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.patch(subgroupUrl(subgroupId), { action: "remove", userId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subgroupsKey });
      setRemoving(null);
    },
  });
  const subgroup = detail.data;

  return (
    <section aria-label="Subgroup members" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Back to Subgroups
        </Button>
        {subgroup && canUpdate && (
          <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add Users</Button>
        )}
      </div>
      {detail.isPending && <Skeleton className="h-24 w-full" />}
      {detail.isError && <p role="alert" className="text-sm text-destructive">{detail.error.message}</p>}
      {subgroup && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-xl font-semibold">{subgroup.name}</h2>
            <span className="text-sm text-muted-foreground">{subgroup.group.name} · {subgroup.memberships.length} {subgroup.memberships.length === 1 ? "user" : "users"}</span>
          </div>
          {subgroup.memberships.length === 0 ? <SubgroupEmpty>No users assigned to this subgroup.</SubgroupEmpty> : (
            <div className="rounded-md border bg-background">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">Name</TableHead>
                    <TableHead scope="col">Username</TableHead>
                    <TableHead scope="col">Role</TableHead>
                    <TableHead scope="col">State</TableHead>
                    <TableHead scope="col">Status</TableHead>
                    {canUpdate && <TableHead scope="col" className="text-right">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {subgroup.memberships.map(({ user }) => (
                    <TableRow key={user.id}>
                      <TableCell className="font-medium">{user.name}</TableCell>
                      <TableCell className="text-muted-foreground">{user.username}</TableCell>
                      <TableCell>{user.role === "REGIONAL_MANAGER" ? "Regional Manager" : "Sales Officer"}</TableCell>
                      <TableCell>{user.group?.name ?? "—"}</TableCell>
                      <TableCell><Badge variant={user.isActive ? "success" : "muted"}>{user.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                      {canUpdate && (
                        <TableCell className="text-right">
                          <Button size="sm" variant="ghost" aria-label={`Remove ${user.name} from subgroup`}
                            onClick={() => { remove.reset(); setRemoving(user); }}>
                            Remove
                          </Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          {adding && <AddSubgroupUsersDialog subgroup={subgroup} onClose={() => setAdding(false)} />}
          {removing && (
            <Dialog open onOpenChange={(open) => { if (!open && !remove.isPending) setRemoving(null); }}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Remove User</DialogTitle>
                  <DialogDescription>Remove {removing.name} (@{removing.username}) from {subgroup.name}?</DialogDescription>
                </DialogHeader>
                {remove.isError && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
                <DialogFooter>
                  <Button variant="outline" disabled={remove.isPending} onClick={() => setRemoving(null)}>Cancel</Button>
                  <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(removing.id)}>
                    {remove.isPending ? "Removing…" : "Remove from Subgroup"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          )}
        </>
      )}
    </section>
  );
}

function AddSubgroupUsersDialog({ subgroup, onClose }: { subgroup: SubgroupDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const officers = useQuery({
    queryKey: ["officers", "subgroup-picker"],
    queryFn: () => api.get<Officer[]>("/api/users/officers?filter=active&roles=all"),
  });
  const add = useMutation({
    mutationFn: (userIds: string[]) => api.patch(subgroupUrl(subgroup.id), { action: "add", userIds }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: subgroupsKey });
      onClose();
    },
    onError: () => { void qc.invalidateQueries({ queryKey: ["officers", "subgroup-picker"] }); },
  });
  const members = new Set(subgroup.memberships.map(({ user }) => user.id));
  const options = (officers.data ?? []).filter(({ id }) => !members.has(id)).map((user) => ({
    value: user.id,
    label: `${user.name} (@${user.username})${user.groupName ? ` · ${user.groupName}` : ""}`,
  }));
  const availableIds = new Set(options.map(({ value }) => value));
  const canAdd = selected.length > 0 && selected.every((id) => availableIds.has(id));

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !add.isPending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add Users to {subgroup.name}</DialogTitle>
          <DialogDescription>Select active Sales Officers and Regional Managers to add.</DialogDescription>
        </DialogHeader>
        {officers.isPending ? <Skeleton className="h-10 w-full" /> : officers.isError ? (
          <p role="alert" className="text-sm text-destructive">{officers.error.message}</p>
        ) : (
          <SearchableMultiSelect
            options={options}
            value={selected}
            onChange={setSelected}
            label="Users"
            placeholder="Select users"
            searchPlaceholder="Search name, username or state"
            emptyText="No more active users to add."
            noMatchText="No users match your search."
            removeLabel="Deselect {name}"
            unavailableLabel="User unavailable"
            disabled={add.isPending}
          />
        )}
        {add.isError && <p role="alert" className="text-sm text-destructive">{add.error.message}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={add.isPending} onClick={onClose}>Cancel</Button>
          <Button disabled={!canAdd || add.isPending} onClick={() => add.mutate(selected)}>
            {add.isPending ? "Adding…" : "Add Users"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
