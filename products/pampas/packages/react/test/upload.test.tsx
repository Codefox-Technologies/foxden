import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, validateDefinition, DEFAULT_STRINGS, type Field } from "@codefoxai/pampas-core";
import { UploadContext, type UploadHandle } from "../src/context";
import { UploadField } from "../src/fields/Upload";

function makeField(validation: Record<string, unknown> = {}): Field {
  const r = validateDefinition({ schemaVersion: 1, pages: [{ id: "p1" }], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } }, logic: [],
    fields: [{ id: "up", key: "up", type: "file_upload", label: "Files", pageId: "p1", validation }] });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.definition.fields[0];
}

function Harness({ handle, field, onCommitted }: { handle: UploadHandle | null; field: Field; onCommitted?: (v: unknown) => void }) {
  const [value, setValue] = useState<string[]>([]);
  return (
    <UploadContext.Provider value={handle}>
      <UploadField field={field} value={value} onChange={(v) => { setValue(v as string[]); onCommitted?.(v); }} required={false} strings={DEFAULT_STRINGS} id="pf-up" />
    </UploadContext.Provider>
  );
}

describe("<UploadField>", () => {
  it("choosing a file calls upload with the field id and commits the returned fileId via onChange", async () => {
    const upload = vi.fn(async (_fieldId: string, file: File, onProgress: (s: number, t: number) => void) => {
      onProgress(file.size, file.size);
      return { fileId: "f-1", name: file.name, size: file.size };
    });
    const onCommitted = vi.fn();
    const { container } = render(<Harness handle={{ upload }} field={makeField()} onCommitted={onCommitted} />);
    await userEvent.upload(screen.getByLabelText("Add file"), new File(["hello"], "hello.txt", { type: "text/plain" }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(["f-1"]));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toBe("up");
    expect(upload.mock.calls[0][1].name).toBe("hello.txt");
    // committed row: name shown, Remove present, list is a polite live region
    expect(screen.getByText("hello.txt")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Remove/ })).toBeTruthy();
    expect(container.querySelector(".pf-upload-list")!.getAttribute("aria-live")).toBe("polite");
  });

  it("Remove drops the fileId from the committed value", async () => {
    const upload = vi.fn(async (_f: string, file: File) => ({ fileId: "f-4", name: file.name, size: file.size }));
    const onCommitted = vi.fn();
    render(<Harness handle={{ upload }} field={makeField()} onCommitted={onCommitted} />);
    await userEvent.upload(screen.getByLabelText("Add file"), new File(["x"], "x.txt", { type: "text/plain" }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(["f-4"]));
    await userEvent.click(screen.getByRole("button", { name: /Remove/ }));
    expect(onCommitted).toHaveBeenLastCalledWith([]);
    expect(screen.queryByText("x.txt")).toBeNull();
  });

  it("Remove calls handle.remove with the fileId before dropping the row", async () => {
    const upload = vi.fn(async (_f: string, file: File) => ({ fileId: "f-6", name: file.name, size: file.size }));
    const remove = vi.fn(async (_id: string) => {});
    const onCommitted = vi.fn();
    render(<Harness handle={{ upload, remove }} field={makeField()} onCommitted={onCommitted} />);
    await userEvent.upload(screen.getByLabelText("Add file"), new File(["x"], "x.txt", { type: "text/plain" }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(["f-6"]));
    await userEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(onCommitted).toHaveBeenLastCalledWith([]));
    expect(remove).toHaveBeenCalledWith("f-6");
  });

  it("a failed remove keeps the row and shows the error", async () => {
    const upload = vi.fn(async (_f: string, file: File) => ({ fileId: "f-7", name: file.name, size: file.size }));
    const remove = vi.fn(async () => { throw new ApiError("already_submitted", 409); });
    const onCommitted = vi.fn();
    render(<Harness handle={{ upload, remove }} field={makeField()} onCommitted={onCommitted} />);
    await userEvent.upload(screen.getByLabelText("Add file"), new File(["x"], "x.txt", { type: "text/plain" }));
    await waitFor(() => expect(onCommitted).toHaveBeenCalledWith(["f-7"]));
    await userEvent.click(screen.getByRole("button", { name: /Remove/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(onCommitted).toHaveBeenCalledTimes(1);
    expect(screen.getByText("x.txt")).toBeTruthy();
  });

  it("the input is single-select and disabled once maxFiles is reached", async () => {
    const upload = vi.fn(async (_f: string, file: File) => ({ fileId: "f-5", name: file.name, size: file.size }));
    render(<Harness handle={{ upload }} field={makeField({ maxFiles: 1 })} />);
    const input = screen.getByLabelText("Add file") as HTMLInputElement;
    expect(input.multiple).toBe(false);
    await userEvent.upload(input, new File(["x"], "x.txt", { type: "text/plain" }));
    await waitFor(() => expect(input.disabled).toBe(true));
  });

  it("two uploads completing in the same tick commit cumulatively — no dropped id (PR #329 follow-up c)", async () => {
    const resolvers: Array<(r: { fileId: string; name: string; size: number }) => void> = [];
    const upload = vi.fn((_fieldId: string, _file: File, _onProgress: (s: number, t: number) => void) =>
      new Promise<{ fileId: string; name: string; size: number }>((res) => { resolvers.push(res); }));
    const onCommitted = vi.fn();
    render(<Harness handle={{ upload }} field={makeField()} onCommitted={onCommitted} />);
    await userEvent.upload(screen.getByLabelText("Add file"), [
      new File(["a"], "a.txt", { type: "text/plain" }),
      new File(["b"], "b.txt", { type: "text/plain" }),
    ]);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    // both completions land in ONE tick — the second must see the first's commit
    await act(async () => {
      resolvers[0]({ fileId: "f-a", name: "a.txt", size: 1 });
      resolvers[1]({ fileId: "f-b", name: "b.txt", size: 1 });
    });
    expect(onCommitted).toHaveBeenNthCalledWith(1, ["f-a"]);
    expect(onCommitted).toHaveBeenNthCalledWith(2, ["f-a", "f-b"]);
  });
});
