import type { JobErrorReason } from "../domain/jobs.ts";

/** 外のもの（LLM、文字起こし）に頼んだのに、仕事の結果を得られなかったわけ。`message` は仕事の失敗の `detail` にそのまま入る。 */
export class JobFailure extends Error {
  override readonly name = "JobFailure";
  readonly reason: JobErrorReason;

  constructor(reason: JobErrorReason, detail: string) {
    super(detail);
    this.reason = reason;
  }
}
