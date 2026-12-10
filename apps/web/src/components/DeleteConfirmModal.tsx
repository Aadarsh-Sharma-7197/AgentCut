import { StudioDialog } from "./ui/dialog";
import { Button } from "./ui/controls";
import React, { useState } from "react";
import type { Project } from "@agentcut/shared";

interface DeleteConfirmModalProps {
  project: Project | null;
  onClose: () => void;
  onConfirm: (id: string) => Promise<void>;
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  project,
  onClose,
  onConfirm
}) => {
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!project) return null;

  const handleConfirm = async () => {
    setIsDeleting(true);
    setError(null);
    try {
      await onConfirm(project.id);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to delete project.";
      setError(msg);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <StudioDialog title="Delete project?" description={`“${project.name}” will be removed from your studio. The original media stays on disk.`} locked={isDeleting} onClose={onClose}>
        <div>
          {error && <div className="form-error" style={{ marginTop: "0.75rem" }}>{error}</div>}
        </div>
        <div className="modal-footer">
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isDeleting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={handleConfirm}
            disabled={isDeleting}
          >
            {isDeleting ? "Deleting..." : "Delete Project"}
          </Button>
        </div>
    </StudioDialog>
  );
};

