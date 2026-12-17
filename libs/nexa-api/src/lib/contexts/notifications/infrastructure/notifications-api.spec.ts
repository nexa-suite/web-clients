import { provideHttpClient } from "@angular/common/http";
import {
  HttpTestingController,
  provideHttpClientTesting,
} from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { firstValueFrom } from "rxjs";
import { NEXA_API_HTTP_CONFIGURATION } from "../../../http/nexa-http";
import { NexaNotificationsApi } from "./notifications-api";

describe("NexaNotificationsApi", () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        {
          provide: NEXA_API_HTTP_CONFIGURATION,
          useValue: { apiBaseUrl: "http://localhost:8080/api/v1" },
        },
      ],
    });
  });

  it("adapts the inbox, unread count and mark-read HTTP contract", async () => {
    const api = TestBed.inject(NexaNotificationsApi);
    const http = TestBed.inject(HttpTestingController);

    const page = firstValueFrom(api.list(true));
    const list = http.expectOne(
      "http://localhost:8080/api/v1/notifications?unread=true",
    );
    expect(list.request.method).toBe("GET");
    list.flush({ items: [], unreadCount: 0, limit: 25 });
    await expect(page).resolves.toEqual({
      items: [],
      unreadCount: 0,
      limit: 25,
    });

    const count = firstValueFrom(api.unreadCount());
    const unread = http.expectOne(
      "http://localhost:8080/api/v1/notifications/unread-count",
    );
    expect(unread.request.method).toBe("GET");
    unread.flush({ unreadCount: 2 });
    await expect(count).resolves.toEqual({ unreadCount: 2 });

    const updated = firstValueFrom(api.markRead("notice/1"));
    const mark = http.expectOne(
      "http://localhost:8080/api/v1/notifications/notice%2F1/read",
    );
    expect(mark.request.method).toBe("POST");
    mark.flush(null, { status: 204, statusText: "No Content" });
    await updated;

    http.verify();
  });

  it("updates one workspace preference with the current settings precondition", async () => {
    const api = TestBed.inject(NexaNotificationsApi);
    const http = TestBed.inject(HttpTestingController);
    const url = "http://localhost:8080/api/v1/workspaces/workspace-1/notifications";
    const preference = {
      eventCategory: "BUYER_SALES_MESSAGE",
      channel: "IN_APP",
      enabled: true,
      version: 3,
    };

    const loaded = firstValueFrom(api.workspaceSettings("workspace-1"));
    const read = http.expectOne(url);
    expect(read.request.method).toBe("GET");
    read.flush({ preferences: [preference], version: 7 });
    const settings = await loaded;

    const disabled = { ...preference, enabled: false };
    const saved = firstValueFrom(api.updateWorkspacePreference("workspace-1", disabled, settings.version));
    const command = http.expectOne(url);
    expect(command.request.method).toBe("PATCH");
    expect(command.request.headers.get("If-Match")).toBe('"7"');
    expect(command.request.body).toEqual({ preferences: [disabled] });
    const result = { preferences: [{ ...disabled, version: 4 }], version: 8 };
    command.flush(result);
    await expect(saved).resolves.toEqual(result);
    http.verify();
  });
});
