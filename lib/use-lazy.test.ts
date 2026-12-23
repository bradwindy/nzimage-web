import { expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/preact";
import { useLazy } from "./use-lazy";

it("runs the latest onError, not the one from when the load started", async () => {
  let fail!: () => void;
  const load = () => new Promise<string>((_, reject) => (fail = () => reject(new Error("offline"))));
  const [first, latest] = [vi.fn(), vi.fn()];
  const { rerender } = renderHook(({ onError }) => useLazy(load, true, onError), { initialProps: { onError: first } });

  rerender({ onError: latest });
  fail();
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(1));
  expect(first).not.toHaveBeenCalled();
});

it("loads once wanted, and tries again after a failure", async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue("dialog");
  const onError = vi.fn();
  const { result, rerender } = renderHook(({ wanted }) => useLazy(load, wanted, onError), {
    initialProps: { wanted: false },
  });
  expect(load).not.toHaveBeenCalled();

  rerender({ wanted: true });
  await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
  expect(result.current).toBeNull();

  rerender({ wanted: false });
  rerender({ wanted: true });
  await waitFor(() => expect(result.current).toBe("dialog"));
  expect(load).toHaveBeenCalledTimes(2);
});
