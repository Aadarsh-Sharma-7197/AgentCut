import { StudioDialog } from "./ui/dialog";
import { Button, Input } from "./ui/controls";
import React, { useState, useEffect } from "react";

interface CreateProjectModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}

export const CreateProjectModal: React.FC<CreateProjectModalProps> = ({
  isOpen,
  onClose,
  onSubmit
}) => {
  const [name, setName] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setValidationError(null);
      setIsSubmitting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();

    if (!trimmed) {
      setValidationError("Project name cannot be empty or whitespace only.");
      return;
    }

    if (trimmed.length > 100) {
      setValidationError("Project name cannot exceed 100 characters.");
      return;
    }

    setValidationError(null);
    setIsSubmitting(true);

    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Failed to create project.";
      setValidationError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <StudioDialog title="Create project" locked={isSubmitting} onClose={onClose}>
        <form onSubmit={handleSubmit}>
          <div className="modal-body">
            <div className="form-group">
              <label htmlFor="projectName" className="form-label">
                Project Name
              </label>
              <Input
                id="projectName"
                type="text"

                placeholder="e.g. Studio interview"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                disabled={isSubmitting}
                maxLength={100}
              />
              {validationError && (
                <div className="form-error">{validationError}</div>
              )}
            </div>
          </div>
          <div className="modal-footer">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isSubmitting}
            >
              Cancel
            </Button>
            <Button
              type="submit"

              disabled={isSubmitting}
            >
              {isSubmitting ? "Creating..." : "Create Project"}
            </Button>
          </div>
        </form>
    </StudioDialog>
  );
};

