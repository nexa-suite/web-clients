import { DatePipe } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  inject,
  OnInit,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { distinctUntilChanged, map } from "rxjs";
import { NexaButton, NexaSurface } from "nexa-ui";
import { BuyerBusinessDocumentsStore } from "../application/buyer-business-documents.store";
import type {
  BusinessDocumentListState,
  BuyerBusinessDocument,
} from "../application/business-documents.models";
import {
  businessDocumentStatusLabel,
  businessDocumentTypeLabel,
} from "./business-document-labels";

@Component({
  selector: "portal-business-documents-page",
  standalone: true,
  imports: [DatePipe, NexaButton, NexaSurface, RouterLink],
  templateUrl: "./business-documents-page.component.html",
  styleUrl: "./business-documents-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BusinessDocumentsPageComponent implements OnInit {
  protected readonly store = inject(BuyerBusinessDocumentsStore);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly paymentId = signal<string | undefined>(undefined);
  protected readonly documentTypeLabel = businessDocumentTypeLabel;
  protected readonly statusLabel = businessDocumentStatusLabel;

  ngOnInit(): void {
    this.route.paramMap.pipe(
      map((params) => params.get("paymentId") ?? undefined),
      distinctUntilChanged(),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe((paymentId) => {
      this.paymentId.set(paymentId);
      void this.store.load(0, paymentId);
    });
  }

  protected retry(state: BusinessDocumentListState): void {
    if (state.kind === "error") void this.store.load(state.requestedPage, this.paymentId());
  }

  protected refreshReceipts(state: BusinessDocumentListState): void {
    void this.store.load(state.page?.page ?? 0, this.paymentId());
  }

  protected pageBy(offset: number, page: number): void {
    void this.store.changePage(page + offset, this.paymentId());
  }

  protected download(document: BuyerBusinessDocument): void {
    void this.store.download(document);
  }

  protected downloadBusy(documentId: string): boolean {
    const state = this.store.downloadState();
    return state.kind === "loading" && state.documentId === documentId;
  }

  protected anyDownloadBusy(): boolean {
    return this.store.downloadState().kind === "loading";
  }
}
