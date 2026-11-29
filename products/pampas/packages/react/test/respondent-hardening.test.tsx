import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, DEFAULT_STRINGS, validateDefinition, type Field, type FormDefinition } from "@codefoxai/pampas-core";
import { Form } from "../src/index";
import { UploadContext, type UploadHandle } from "../src/context";
import { UploadField } from "../src/fields/Upload";
import type { FieldProps } from "../src/fields/types";

function def(fields: Record<string, unknown>[], extra: Record<string, unknown> = {}): FormDefinition {
  const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], logic: [], screens: { thankYou: { message: "x" } }, fields, ...extra });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition;
}

describe("upload: a failed file never locks the field (R-01)", () => {
  it("a failed row offers Remove, does not hold a slot, and the respondent can pick again", async () => {
    const field = def([{ id: "up", key: "up", type: "file_upload", label: "Files", pageId: "p1", validation: { maxFiles: 1 } }]).fields[0] as Field;
    const report = vi.fn();
    const upload = vi.fn().mockRejectedValueOnce(new ApiError("upload_type_mismatch", 415)).mockResolvedValueOnce({ fileId: "f-2", name: "b.txt", size: 1 });
    function Harness({ handle }: { handle: UploadHandle }) {
      const [value, setValue] = useState<string[]>([]);
      return <UploadContext.Provider value={handle}><UploadField field={field} value={value} onChange={(v) => setValue(v as string[])} required={false} strings={DEFAULT_STRINGS} id="pf-up" /></UploadContext.Provider>;
    }
    render(<Harness handle={{ upload, report }} />);
    const input = screen.getByLabelText("Add file") as HTMLInputElement;
    await userEvent.upload(input, new File(["x"], "a.exe"));
    await screen.findByText("This file type isn't accepted here.");
    expect(input.disabled).toBe(false); // the failed row holds no slot
    expect(report).toHaveBeenLastCalledWith("up", 1); // the form knows a row is unsettled
    await userEvent.click(screen.getByRole("button", { name: "Remove a.exe" }));
    expect(screen.queryByText("a.exe")).toBeNull();
    expect(report).toHaveBeenLastCalledWith("up", 0);
    await userEvent.upload(input, new File(["y"], "b.txt"));
    await waitFor(() => expect(screen.getByText("b.txt")).toBeTruthy());
  });
});

describe("round 2", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("a late onChange (an upload finishing) never erases answers typed meanwhile", async () => {
    // a stand-in for any widget that answers after an await: it keeps the onChange of the
    // render it mounted in and calls it later, exactly what Upload's startUpload does
    let fireLate!: () => void;
    function Late({ onChange }: FieldProps) {
      useEffect(() => { fireLate = () => onChange({ fileId: "late" }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <span>late widget</span>;
    }
    const onSubmitted = vi.fn();
    render(<Form definition={def([
      { id: "sig", key: "sig", type: "signature", label: "Sign", pageId: "p1" },
      { id: "browser", key: "browser", type: "short_text", label: "Browser", pageId: "p1" },
    ])} mode="preview" components={{ signature: Late }} onSubmitted={onSubmitted} />);
    await userEvent.type(await screen.findByLabelText(/Browser/), "Firefox");
    act(() => fireLate()); // the "upload" finishes after the typing
    expect((screen.getByLabelText(/Browser/) as HTMLInputElement).value).toBe("Firefox");
    await userEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    expect(onSubmitted.mock.calls[0][0].answers).toEqual({ sig: { fileId: "late" }, browser: "Firefox" });
  });

});
