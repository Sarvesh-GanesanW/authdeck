interface Visit {
  come: () => void;
  timer: ReturnType<typeof setTimeout> | null;
}

/** One at a time: who comes while another is still there waits until that one has gone. */
export class OneAtATime {
  private there: Visit | null = null;
  private waiting: Visit[] = [];

  /** Who has waited for `patience` ms comes in all the same: one that never goes must not keep the others out for good. */
  constructor(private readonly patience: number) {}

  get free(): boolean {
    return this.there === null;
  }

  /** `come` is called at once, or when its turn is there. Returns how to go again, also before its turn. */
  enter(come: () => void): () => void {
    const visit: Visit = { come, timer: null };
    if (this.free) this.let(visit);
    else {
      this.waiting.push(visit);
      visit.timer = setTimeout(() => this.let(visit), this.patience);
    }
    return () => {
      this.forget(visit);
      if (this.there !== visit) return;
      this.there = null;
      const next = this.waiting[0];
      if (next) this.let(next);
    };
  }

  private let(visit: Visit): void {
    this.forget(visit);
    this.there = visit;
    visit.come();
  }

  /** It no longer waits. */
  private forget(visit: Visit): void {
    if (visit.timer) clearTimeout(visit.timer);
    visit.timer = null;
    this.waiting = this.waiting.filter((v) => v !== visit);
  }
}
