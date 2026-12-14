import { describe, expect, test } from "vitest";
import { JobFailure } from "./job-failure.ts";
import { flux, readImage } from "./painter.ts";

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

describe("readImage", () => {
  test("base64 の JPEG と PNG を、バイトと種類にする", () => {
    expect(readImage({ image: base64(JPEG) })).toEqual({ bytes: JPEG, mediaType: "image/jpeg" });
    expect(readImage({ image: base64(PNG) })).toEqual({ bytes: PNG, mediaType: "image/png" });
  });

  test("image のない答え、base64 でない答え、絵でない答え、大きすぎる答えは badOutput", () => {
    for (const output of [{}, { image: "" }, { image: "%%%" }, { image: base64(new Uint8Array([1, 2, 3, 4, 5])) }, { image: "A".repeat(2_100_000) }]) {
      expect(() => readImage(output)).toThrow(JobFailure);
      try {
        readImage(output);
      } catch (error) {
        expect((error as JobFailure).reason).toBe("badOutput");
      }
    }
  });
});

describe("flux", () => {
  test("場面の文と手数を渡し、答えの絵を返す", async () => {
    const asked: unknown[] = [];
    const painter = flux(async (input) => {
      asked.push(input);
      return { image: base64(JPEG) };
    });
    expect(await painter.paint("a park")).toEqual({ bytes: JPEG, mediaType: "image/jpeg" });
    expect(asked).toEqual([{ prompt: "a park", steps: 6 }]);
  });

  test("Workers AI が投げたら providerError", async () => {
    const painter = flux(async () => {
      throw new Error("capacity");
    });
    await expect(painter.paint("a park")).rejects.toMatchObject({ reason: "providerError" });
  });
});
