"use client";

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ColumnDef } from "@tanstack/react-table";
import { Plus, MoreHorizontal } from "lucide-react";
import { DataTable } from "@/components/tables/DataTable";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatDate } from "@/lib/utils";
import { PageHeader } from "@/components/layout/PageHeader";
import { AddManagerModal, type UserRow } from "@/components/modals/AddManagerModal";

type User = UserRow & {
  isActive: boolean;
  createdAt: string;
  courseId?: string | null;
  courseIds?: string[];
  courseTitle?: string | null;
  courseTitles?: string[];
};

export function UsersListPage({
  apiPath,
  title,
  addTitle,
  ModalComponent,
  allowMultipleCourses = false,
}: {
  apiPath: string;
  title: string;
  addTitle: string;
  ModalComponent: React.ComponentType<any>;
  allowMultipleCourses?: boolean;
}) {
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);
  const [editUser, setEditUser] = useState<User | undefined>();
  const queryKey = apiPath.includes("mentor") ? "mentors" : "managers";
  const isMentorList = apiPath.includes("mentor");

  const { data: users = [], isLoading } = useQuery<User[]>({
    queryKey: [queryKey],
    queryFn: () => fetch(apiPath).then((r) => r.json()),
  });

  const toggleActive = useMutation({
    mutationFn: async ({ id, isActive }: { id: string; isActive: boolean }) => {
      const res = await fetch(`${apiPath}/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !isActive }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Update failed");
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [queryKey] }),
    onError: (err) => window.alert(err instanceof Error ? err.message : "Update failed"),
  });

  const deleteUser = useMutation({
    mutationFn: async (id: string) => {
      const res = await fetch(`${apiPath}/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? "Delete failed");
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [queryKey] });
      queryClient.invalidateQueries({ queryKey: ["trash"] });
    },
    onError: (err) => window.alert(err instanceof Error ? err.message : "Delete failed"),
  });

  const columns: ColumnDef<User>[] = [
    { accessorKey: "name", header: "Name" },
    { accessorKey: "email", header: "Email" },
    { accessorKey: "phone", header: "Phone" },
    ...(isMentorList
      ? [
          {
            accessorKey: "courseTitle",
            header: "Assigned Courses",
            cell: ({ row }: { row: { original: User } }) => {
              const titles = row.original.courseTitles?.length
                ? row.original.courseTitles
                : row.original.courseTitle
                  ? [row.original.courseTitle]
                  : [];
              if (!titles.length) {
                return <span className="text-xs text-muted-foreground italic">Not Assigned</span>;
              }
              return (
                <div className="flex flex-wrap gap-1">
                  {titles.map((title) => (
                    <Badge key={title} variant="outline" className="bg-primary/5 text-primary border-primary/20">
                      {title}
                    </Badge>
                  ))}
                </div>
              );
            },
          },
        ]
      : []),
    {
      accessorKey: "createdAt",
      header: "Joined",
      cell: ({ row }) => formatDate(row.original.createdAt),
    },
    {
      accessorKey: "isActive",
      header: "Status",
      cell: ({ row }) => (
        <Badge variant={row.original.isActive ? "success" : "destructive"}>
          {row.original.isActive ? "Active" : "Inactive"}
        </Badge>
      ),
    },
    {
      id: "actions",
      cell: ({ row }) => (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" onClick={(e) => e.stopPropagation()}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={() =>
                toggleActive.mutate({ id: row.original.id, isActive: row.original.isActive })
              }
            >
              {row.original.isActive ? "Deactivate" : "Activate"}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setEditUser(row.original);
                setModalOpen(true);
              }}
            >
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => {
                if (confirm(`Move ${row.original.name} to trash?`)) {
                  deleteUser.mutate(row.original.id);
                }
              }}
            >
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
  ];

  if (isLoading) return <div className="text-muted-foreground">Loading...</div>;

  return (
    <div className="space-y-6">
      <PageHeader title={title}>
        <Button
          onClick={() => {
            setEditUser(undefined);
            setModalOpen(true);
          }}
          className="w-full sm:w-auto"
        >
          <Plus className="h-4 w-4 mr-2" /> {addTitle}
        </Button>
      </PageHeader>
      <DataTable
        columns={columns}
        data={users}
        searchPlaceholder={`Search ${title.toLowerCase()}...`}
      />
      <ModalComponent
        open={modalOpen}
        onOpenChange={(open: boolean) => {
          setModalOpen(open);
          if (!open) setEditUser(undefined);
        }}
        user={editUser}
        allowMultipleCourses={allowMultipleCourses}
      />
    </div>
  );
}

