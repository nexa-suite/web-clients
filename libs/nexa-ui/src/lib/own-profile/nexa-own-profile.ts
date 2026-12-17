import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, signal, untracked } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { firstValueFrom, type Observable } from "rxjs";
import { NexaButton } from "../button/nexa-button";
import { NexaLoadingSkeleton } from "../loading-skeleton/nexa-loading-skeleton";
import { NexaSurface } from "../surface/nexa-surface";

interface ProfileFields {
  readonly displayName: string;
  readonly phone: string | null;
  readonly preferredLanguage: string;
  readonly timezone: string;
}

interface ProfileSnapshot extends ProfileFields {
  readonly email: string;
  readonly version: number;
}

@Component({
  selector: "nexa-own-profile",
  imports: [NexaButton, NexaLoadingSkeleton, NexaSurface],
  templateUrl: "./nexa-own-profile.html",
  styleUrl: "./nexa-own-profile.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NexaOwnProfile {
  readonly sessionEpoch = input.required<number | null>();
  readonly tenant = input<string>();
  readonly workspace = input<string>();
  readonly readProfile = input.required<() => Observable<ProfileSnapshot>>();
  readonly saveProfile = input.required<(details: ProfileFields, version: number) => Observable<ProfileSnapshot>>();
  private readonly destroyRef = inject(DestroyRef);
  private readonly revision = signal(0);
  private readonly loaded = signal<{ epoch: number; profile: ProfileSnapshot } | null>(null);
  protected readonly profile = computed(() => {
    const loaded = this.loaded();
    return loaded && loaded.epoch === this.sessionEpoch() ? loaded.profile : null;
  });
  protected readonly draft = signal<ProfileFields | null>(null);
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal("");
  protected readonly feedback = signal("");
  protected readonly conflict = signal(false);
  protected readonly initials = computed(() => this.profile()?.displayName.trim().split(/\s+/u)
    .slice(0, 2).map(word => [...word][0]).join("").toLocaleUpperCase() || "N");

  constructor() {
    effect((onCleanup) => {
      const epoch = this.sessionEpoch();
      const read = this.readProfile();
      this.revision();
      this.loaded.set(null);
      this.draft.set(null);
      this.error.set("");
      this.feedback.set("");
      this.conflict.set(false);
      this.loading.set(epoch !== null);
      this.saving.set(false);
      if (epoch === null) return;
      const request = untracked(() => read().subscribe({
        next: profile => {
          if (this.sessionEpoch() !== epoch) return;
          this.setProfile(epoch, profile);
          this.loading.set(false);
        },
        error: () => {
          if (this.sessionEpoch() !== epoch) return;
          this.loading.set(false);
          this.error.set("Your profile could not be loaded. Try again.");
        },
      }));
      onCleanup(() => request.unsubscribe());
    });
  }

  protected reload(): void {
    this.revision.update(value => value + 1);
  }

  protected change(field: keyof ProfileFields, event: Event): void {
    const control = event.target as HTMLInputElement | HTMLSelectElement;
    this.draft.update(value => value && { ...value, [field]: control.value });
    this.feedback.set("");
  }

  protected async submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const epoch = this.sessionEpoch();
    const current = this.profile();
    const draft = this.draft();
    if (epoch === null || !current || !draft || this.saving() || this.conflict()) return;
    const details = {
      displayName: draft.displayName.trim(),
      phone: draft.phone?.trim() || null,
      preferredLanguage: draft.preferredLanguage,
      timezone: draft.timezone.trim(),
    };
    if (!details.displayName || !details.timezone) {
      this.error.set("Enter a display name and time zone.");
      return;
    }
    this.saving.set(true);
    this.error.set("");
    this.feedback.set("");
    try {
      const saved = await firstValueFrom(this.saveProfile()(details, current.version)
        .pipe(takeUntilDestroyed(this.destroyRef)));
      if (this.destroyRef.destroyed || epoch !== this.sessionEpoch()) return;
      this.setProfile(epoch, saved);
      this.feedback.set("Your profile was updated.");
    } catch (error) {
      if (this.destroyRef.destroyed || epoch !== this.sessionEpoch()) return;
      const status = (error as { status?: number } | null)?.status;
      if (status === 409 || status === 412) {
        this.conflict.set(true);
        this.error.set("This profile changed in another session. Reload the saved profile before trying again.");
      } else if (status === 400 || status === 422) {
        this.error.set("Check the display name, phone and time zone.");
      } else {
        this.error.set("The update could not be confirmed. Your edits are still here.");
      }
    } finally {
      if (!this.destroyRef.destroyed && epoch === this.sessionEpoch()) this.saving.set(false);
    }
  }

  private setProfile(epoch: number, profile: ProfileSnapshot): void {
    this.loaded.set({ epoch, profile });
    const { displayName, phone, preferredLanguage, timezone } = profile;
    this.draft.set({ displayName, phone, preferredLanguage, timezone });
  }
}
