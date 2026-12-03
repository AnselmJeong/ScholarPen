import React, { useCallback, useEffect, useState } from "react";
import { Folder, Pencil, Trash2 } from "lucide-react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { List, ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { AppDialog } from "@/components/ui/app-dialog";
import type { ProjectInfo } from "@shared/rpc-types";

type RowMode = { path: string; kind: "rename"; name: string } | { path: string; kind: "trash" };

/**
 * Renames project folders or moves them to the Trash. A project that is open
 * is closed first and, after a rename, opened again under its new name.
 */
export function ManageProjectsDialog({
  isOpen,
  onOpenChange,
  projects,
  activeProject,
  onRename,
  onTrash,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  projects: ProjectInfo[];
  activeProject: ProjectInfo | null;
  onRename: (project: ProjectInfo, newName: string) => Promise<ProjectInfo>;
  onTrash: (project: ProjectInfo) => Promise<void>;
}) {
  const [mode, setMode] = useState<RowMode | null>(null);
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ status: "error" | "success"; message: string } | null>(null);

  // Astryx keeps a closed dialog mounted: start clean every time it opens.
  useEffect(() => {
    if (!isOpen) return;
    setMode(null);
    setNotice(null);
  }, [isOpen]);

  // A project opened from a folder outside the projects root is not listed there.
  const rows = activeProject && !projects.some(project => project.path === activeProject.path)
    ? [activeProject, ...projects]
    : projects;

  const run = async (project: ProjectInfo, work: () => Promise<string>) => {
    setBusyPath(project.path);
    setNotice(null);
    try {
      const message = await work();
      setMode(null);
      setNotice({ status: "success", message });
    } catch (error) {
      setNotice({ status: "error", message: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusyPath(null);
    }
  };

  const rename = (project: ProjectInfo, name: string) => {
    if (!name.trim() || name.trim() === project.name) { setMode(null); return; }
    void run(project, async () => {
      const renamed = await onRename(project, name);
      return `Renamed "${project.name}" to "${renamed.name}".`;
    });
  };

  const trash = (project: ProjectInfo) => run(project, async () => {
    await onTrash(project);
    return `Moved "${project.name}" to the Trash. To restore it, drag it from the Trash back into your projects folder.`;
  });

  const busy = busyPath !== null;
  // Like Finder: the whole name is selected, so typing replaces it.
  const selectName = useCallback((input: HTMLInputElement | null) => {
    if (input) requestAnimationFrame(() => input.select());
  }, []);

  return (
    <AppDialog isOpen={isOpen} onOpenChange={open => { if (!busy) onOpenChange(open); }} title="Manage Projects" width={520}
      subtitle="Rename a project folder or move it to the Trash. An open project is closed first."
      purpose={busy ? "required" : "info"}
      footer={<Button label="Done" variant="secondary" isDisabled={busy} onClick={() => onOpenChange(false)} />}>
      {notice && <Banner status={notice.status} title={notice.message} />}
      {rows.length === 0 ? (
        <Banner status="info" title="There are no projects yet." />
      ) : (
        <List hasDividers density="compact" edge="outset" header="Projects">
          {rows.map(project => {
            const isActive = activeProject?.path === project.path;
            const rowMode = mode?.path === project.path ? mode : null;
            const isBusy = busyPath === project.path;
            if (rowMode?.kind === "rename") {
              return (
                <ListItem key={project.path} itemKey={project.path}
                  startContent={<Folder className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
                  label={<TextInput ref={selectName} label={`New name for ${project.name}`} isLabelHidden size="sm" value={rowMode.name} hasAutoFocus
                    isDisabled={isBusy} onChange={name => setMode({ ...rowMode, name })} onEnter={() => rename(project, rowMode.name)} />}
                  description={project.path}
                  endContent={<HStack gap={1}>
                    <Button label="Cancel" variant="ghost" size="sm" isDisabled={isBusy} onClick={() => setMode(null)} />
                    <Button label="Rename" variant="primary" size="sm" isLoading={isBusy}
                      isDisabled={busy || !rowMode.name.trim()} onClick={() => rename(project, rowMode.name)} />
                  </HStack>} />
              );
            }
            if (rowMode?.kind === "trash") {
              return (
                <ListItem key={project.path} itemKey={project.path}
                  startContent={<Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />}
                  label={`Move "${project.name}" to the Trash?`}
                  description={<Text type="supporting" display="block">
                    {isActive ? "It is open and will be closed first. " : ""}The whole folder goes to the Trash; drag it back to restore it.
                  </Text>}
                  endContent={<HStack gap={1}>
                    <Button label="Cancel" variant="ghost" size="sm" isDisabled={isBusy} onClick={() => setMode(null)} />
                    <Button label="Move to Trash" variant="destructive" size="sm" isLoading={isBusy}
                      isDisabled={busy} onClick={() => void trash(project)} />
                  </HStack>} />
              );
            }
            return (
              <ListItem key={project.path} itemKey={project.path}
                startContent={<Folder className="h-4 w-4 text-muted-foreground" aria-hidden="true" />}
                label={project.name}
                description={project.path}
                endContent={<HStack gap={1} vAlign="center">
                  {isActive && <Badge label="Open" />}
                  <Button label={`Rename ${project.name}`} tooltip="Rename" variant="ghost" size="sm" isIconOnly isDisabled={busy}
                    icon={<Pencil className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={() => { setNotice(null); setMode({ path: project.path, kind: "rename", name: project.name }); }} />
                  <Button label={`Move ${project.name} to the Trash`} tooltip="Move to Trash" variant="ghost" size="sm" isIconOnly isDisabled={busy}
                    icon={<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />}
                    onClick={() => { setNotice(null); setMode({ path: project.path, kind: "trash" }); }} />
                </HStack>} />
            );
          })}
        </List>
      )}
    </AppDialog>
  );
}
