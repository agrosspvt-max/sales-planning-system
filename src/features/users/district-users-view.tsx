"use client";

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
import { cleanDistrictName, DISTRICT_NAME_MAX, districtKey } from "@/lib/district-master";
import type { createUserDistrict, getUserDistrict, listUserDistricts } from "./district-users.server";
import type { listOfficers } from "./service.server";

type District = Awaited<ReturnType<typeof createUserDistrict>>;
type DistrictList = Awaited<ReturnType<typeof listUserDistricts>>;
type DistrictDetail = Awaited<ReturnType<typeof getUserDistrict>>;
type Member = DistrictDetail["memberships"][number]["user"];
type Officer = Awaited<ReturnType<typeof listOfficers>>[number];

const districtsUrl = "/api/users/districts";
const districtsKey = ["user-districts"] as const;
const districtUrl = (id: string) => `${districtsUrl}/${id}`;

function DistrictEmpty({ children }: { children: string }) {
  return <p className="rounded-md border bg-background px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export function DistrictUsersView() {
  const [districtId, setDistrictId] = useState<string | null>(null);
  const [stateId, setStateId] = useState("");
  const [search, setSearch] = useState("");
  const [creating, setCreating] = useState(false);
  const canCreate = useAdminPermission("users", "create");
  const districts = useQuery({
    queryKey: districtsKey,
    queryFn: () => api.get<DistrictList>(districtsUrl),
  });
  const rows = districts.data ?? [];
  const states = Array.from(new Map(rows.map(({ group }) => [group.id, group])).values());
  const query = search.trim().toLowerCase();
  const shown = rows.filter(({ name, group }) =>
    (!stateId || group.id === stateId) && name.toLowerCase().includes(query),
  );

  if (districtId) return <DistrictRoster key={districtId} districtId={districtId} onBack={() => setDistrictId(null)} />;

  return (
    <section aria-label="Districts" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          aria-label="Filter districts by state"
          className="w-full sm:w-44"
          placeholder="All States"
          options={states.map(({ id, name }) => ({ value: id, label: name }))}
          value={stateId}
          onChange={(event) => setStateId(event.target.value)}
        />
        <Input
          aria-label="Search districts"
          className="w-full sm:w-64"
          type="search"
          placeholder="Search districts…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {canCreate && (
          <Button className="sm:ml-auto" onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" /> Create District
          </Button>
        )}
      </div>

      {districts.isPending ? <Skeleton className="h-24 w-full" /> : districts.isError ? (
        <p role="alert" className="text-sm text-destructive">{districts.error.message}</p>
      ) : shown.length === 0 ? (
        <DistrictEmpty>{rows.length ? "No districts match these filters." : "No districts yet."}</DistrictEmpty>
      ) : (
        <div className="rounded-md border bg-background">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">District</TableHead>
                <TableHead scope="col">State</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col" className="text-right">Users</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((district) => (
                <TableRow key={district.id}>
                  <TableCell>
                    <Button variant="link" className="h-auto p-0 text-left whitespace-normal" onClick={() => setDistrictId(district.id)}>
                      {district.name} <ChevronRight className="h-4 w-4 shrink-0" />
                    </Button>
                  </TableCell>
                  <TableCell>{district.group.name}</TableCell>
                  <TableCell><Badge variant={district.isActive ? "success" : "muted"}>{district.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                  <TableCell className="text-right tabular-nums">{district._count.memberships}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      {creating && <CreateDistrictDialog defaultState={stateId} onClose={() => setCreating(false)} onCreate={(district) => {
        setCreating(false);
        setDistrictId(district.id);
        setStateId(district.group.id);
        setSearch("");
      }} />}
    </section>
  );
}

function CreateDistrictDialog({ defaultState, onClose, onCreate }: {
  defaultState: string;
  onClose: () => void;
  onCreate: (district: District) => void;
}) {
  const qc = useQueryClient();
  const [stateId, setStateId] = useState(defaultState);
  const [name, setName] = useState("");
  const states = useQuery({
    queryKey: ["groups"],
    queryFn: () => api.get<District["group"][]>("/api/groups"),
  });
  const create = useMutation({
    mutationFn: () => api.post<District>(districtsUrl, { groupId: stateId, name }),
    onSuccess: (district) => {
      void qc.invalidateQueries({ queryKey: districtsKey });
      void qc.invalidateQueries({ queryKey: ["state-districts", district.group.id] });
      void qc.invalidateQueries({ queryKey: ["territory-districts"] });
      void qc.invalidateQueries({ queryKey: ["market-request-districts"] });
      onCreate(district);
    },
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Create District</DialogTitle>
          <DialogDescription>Choose a state and enter the district name.</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
          <div className="space-y-1.5">
            <Label htmlFor="district-state">State</Label>
            <NativeSelect
              id="district-state"
              required
              value={stateId}
              placeholder={states.isPending ? "Loading states…" : "Select a state"}
              options={(states.data ?? []).map(({ id, name }) => ({ value: id, label: name }))}
              disabled={states.isPending || create.isPending}
              onChange={(event) => setStateId(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="district-name">District name</Label>
            <Input id="district-name" required value={name} maxLength={DISTRICT_NAME_MAX}
              onChange={(event) => setName(event.target.value)} disabled={create.isPending} />
          </div>
          {states.isError && <p role="alert" className="text-sm text-destructive">{states.error.message}</p>}
          {create.isError && <p role="alert" className="text-sm text-destructive">{create.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={create.isPending} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || !states.data || !stateId || !districtKey(cleanDistrictName(name))}>
              {create.isPending ? "Creating…" : "Create District"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DistrictRoster({ districtId, onBack }: { districtId: string; onBack: () => void }) {
  const qc = useQueryClient();
  const canUpdate = useAdminPermission("users", "update");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Member | null>(null);
  const detail = useQuery({
    queryKey: [...districtsKey, districtId],
    queryFn: () => api.get<DistrictDetail>(districtUrl(districtId)),
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api.patch(districtUrl(districtId), { action: "remove", userId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: districtsKey });
      setRemoving(null);
    },
  });
  const district = detail.data;

  return (
    <section aria-label="District members" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="outline" size="sm" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> Back to Districts
        </Button>
        {district?.isActive && canUpdate && (
          <Button onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" /> Add Users</Button>
        )}
      </div>
      {detail.isPending && <Skeleton className="h-24 w-full" />}
      {detail.isError && <p role="alert" className="text-sm text-destructive">{detail.error.message}</p>}
      {district && (
        <>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h2 className="text-xl font-semibold">{district.name}</h2>
            <span className="text-sm text-muted-foreground">{district.group.name} · {district.memberships.length} {district.memberships.length === 1 ? "user" : "users"}</span>
            {!district.isActive && <Badge variant="muted">Inactive</Badge>}
          </div>
          {district.memberships.length === 0 ? <DistrictEmpty>No users assigned to this district.</DistrictEmpty> : (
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
                  {district.memberships.map(({ user }) => (
                    <TableRow key={user.id}>
                      <TableCell className="font-medium">{user.name}</TableCell>
                      <TableCell className="text-muted-foreground">{user.username}</TableCell>
                      <TableCell>{user.role === "REGIONAL_MANAGER" ? "Regional Manager" : "Sales Officer"}</TableCell>
                      <TableCell>{user.group?.name ?? "—"}</TableCell>
                      <TableCell><Badge variant={user.isActive ? "success" : "muted"}>{user.isActive ? "Active" : "Inactive"}</Badge></TableCell>
                      {canUpdate && (
                        <TableCell className="text-right">
                          <Button size="sm" variant="ghost" aria-label={`Remove ${user.name} from district`}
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
          {adding && <AddDistrictUsersDialog district={district} onClose={() => setAdding(false)} />}
          {removing && (
            <Dialog open onOpenChange={(open) => { if (!open && !remove.isPending) setRemoving(null); }}>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Remove User</DialogTitle>
                  <DialogDescription>Remove {removing.name} (@{removing.username}) from {district.name}?</DialogDescription>
                </DialogHeader>
                {remove.isError && <p role="alert" className="text-sm text-destructive">{remove.error.message}</p>}
                <DialogFooter>
                  <Button variant="outline" disabled={remove.isPending} onClick={() => setRemoving(null)}>Cancel</Button>
                  <Button variant="destructive" disabled={remove.isPending} onClick={() => remove.mutate(removing.id)}>
                    {remove.isPending ? "Removing…" : "Remove from District"}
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

function AddDistrictUsersDialog({ district, onClose }: { district: DistrictDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const officers = useQuery({
    queryKey: ["officers", "district-picker"],
    queryFn: () => api.get<Officer[]>("/api/users/officers?filter=active&roles=all"),
  });
  const add = useMutation({
    mutationFn: (userIds: string[]) => api.patch(districtUrl(district.id), { action: "add", userIds }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: districtsKey });
      onClose();
    },
    onError: () => { void qc.invalidateQueries({ queryKey: ["officers", "district-picker"] }); },
  });
  const members = new Set(district.memberships.map(({ user }) => user.id));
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
          <DialogTitle>Add Users to {district.name}</DialogTitle>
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
