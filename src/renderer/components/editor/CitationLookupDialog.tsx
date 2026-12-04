import React, { useState, useEffect } from "react";
import { Button } from "@astryxdesign/core/Button";
import { TextInput } from "@astryxdesign/core/TextInput";
import { AppDialog } from "../ui/app-dialog";
import { parseReferenceIdentifier, type ReferenceIdentifier } from "../../../shared/reference-identifier";

export type CitationLookup = Exclude<ReferenceIdentifier, { kind: "invalid" }>;

interface CitationLookupDialogProps {
  isOpen: boolean;
  isLoading: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (lookup: CitationLookup) => void;
}

/** Asks for a DOI or an ISBN-10/ISBN-13 to resolve and insert as an inline citation. */
export function CitationLookupDialog({
  isOpen,
  isLoading,
  error,
  onClose,
  onSubmit,
}: CitationLookupDialogProps) {
  const [value, setValue] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);

  // Start empty each time the dialog opens.
  useEffect(() => {
    if (isOpen) {
      setValue("");
      setInputError(null);
    }
  }, [isOpen]);

  const change = (next: string) => {
    setValue(next);
    setInputError(null);
  };

  const submit = () => {
    if (isLoading || !value.trim()) return;
    const lookup = parseReferenceIdentifier(value);
    if (lookup.kind === "invalid") {
      setInputError(lookup.message);
      return;
    }
    onSubmit(lookup);
  };

  const shownError = inputError ?? error;
  return (
    <AppDialog isOpen={isOpen} onOpenChange={(open) => { if (!open) onClose(); }} title="Insert Citation by DOI or ISBN" width={460} purpose="form"
      footer={<>
        <Button label="Cancel" variant="secondary" isDisabled={isLoading} onClick={onClose} />
        <Button label={isLoading ? "Resolving…" : "Add & Insert"} variant="primary" isLoading={isLoading}
          isDisabled={isLoading || !value.trim()} onClick={submit} />
      </>}>
      <TextInput label="DOI or ISBN" description="A DOI, or a book's ISBN-10 or ISBN-13 (hyphens optional)."
        value={value} onChange={change} onEnter={submit} placeholder="10.1038/s41586-021-03819-2 or 978-0-262-03384-8"
        isDisabled={isLoading} hasAutoFocus hasSpellCheck={false} autoCapitalize="off"
        status={shownError ? { type: "error", message: shownError } : undefined} statusVariant="detached" />
    </AppDialog>
  );
}
