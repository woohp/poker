import { chromium, expect, firefox, test, type Browser, type Page } from "@playwright/test";
import { createRoom, joinRoom } from "./helpers";

async function joinGame(
    browser: Browser,
    {
        digital = false,
        failableStorage = false,
    }: { digital?: boolean; failableStorage?: boolean } = {},
) {
    const hostContext = await browser.newContext();
    const guestContext = await browser.newContext();
    if (failableStorage) {
        await hostContext.addInitScript(() => {
            const originalSetItem = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!
                .value as (this: Storage, key: string, value: string) => void;
            Object.defineProperty(Storage.prototype, "setItem", {
                configurable: true,
                value(this: Storage, key: string, value: string) {
                    if (
                        key === "poker_game_state" &&
                        (window as Window & { __failPokerPersistence?: boolean })
                            .__failPokerPersistence
                    ) {
                        throw new Error("simulated storage failure");
                    }
                    Reflect.apply(originalSetItem, this, [key, value]);
                },
            });
        });
    }
    const host = await hostContext.newPage();
    const guest = await guestContext.newPage();

    const roomCode = await createRoom(host, "Host", { digital });
    await joinRoom(host, guest, roomCode, "Guest", 2);

    const close = () => Promise.all([hostContext.close(), guestContext.close()]);
    return { host, guest, roomCode, close };
}

async function readGameState(page: Page): Promise<string> {
    return page.evaluate(() =>
        JSON.stringify((window as Window & { __pokerGameState?: unknown }).__pokerGameState),
    );
}

async function savedRevision(page: Page): Promise<number> {
    return page.evaluate(() => {
        const raw = localStorage.getItem("poker_game_state");
        return raw ? (JSON.parse(raw) as { history: unknown[] }).history.length : -1;
    });
}

test("a player can join and leave a game", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser);

    try {
        await expect(host.getByText("Guest", { exact: true })).toBeVisible();
        await guest.getByText("Leave Game", { exact: true }).click();
        await expect(host.getByText("Players (1/10)")).toBeVisible({ timeout: 5_000 });
        await expect(host.getByText("Guest", { exact: true })).not.toBeVisible();
    } finally {
        await close();
    }
});

test("a player can refresh during their turn and continue", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser);

    try {
        await host.getByText("Start Game", { exact: true }).click();
        let currentPage = host;
        await expect
            .poll(async () => {
                if (await host.locator('button[data-action="fold"]').isVisible()) {
                    currentPage = host;
                    return "ready";
                }
                if (await guest.locator('button[data-action="fold"]').isVisible()) {
                    currentPage = guest;
                    return "ready";
                }
                return "waiting";
            })
            .toBe("ready");

        await currentPage.reload();
        await expect(currentPage.locator('button[data-action="fold"]')).toBeVisible({
            timeout: 15_000,
        });
        await currentPage.locator('button[data-action="fold"]').click();

        let outcome = "waiting";
        await expect
            .poll(async () => {
                if (await host.getByText("New Hand", { exact: true }).isVisible()) {
                    outcome = "complete";
                } else if (
                    await currentPage
                        .getByText("The turn changed before this action arrived.", { exact: true })
                        .isVisible()
                ) {
                    outcome = "recovered";
                }
                return outcome;
            })
            .not.toBe("waiting");

        if (outcome === "recovered") {
            await expect(currentPage.locator('button[data-action="fold"]')).toBeEnabled();
            await currentPage.locator('button[data-action="fold"]').click();
        }

        await expect(host.getByText("New Hand", { exact: true })).toBeVisible({ timeout: 10_000 });
    } finally {
        await close();
    }
});

test("the host can refresh mid-hand without replaying old actions", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser);

    try {
        await host.getByText("Start Game", { exact: true }).click();
        const guestAction = guest.locator(
            'button[data-action="check"], button[data-action="call"]',
        );
        await expect(guestAction).toBeVisible();
        await guestAction.click();

        await expect(host.locator('button[data-action="fold"]')).toBeVisible();
        const revisionBeforeRefresh = await savedRevision(host);

        await host.reload();
        await expect(host.locator('button[data-action="fold"]')).toBeVisible({ timeout: 15_000 });
        expect(await savedRevision(host)).toBeGreaterThanOrEqual(revisionBeforeRefresh);

        const hostAction = host.locator('button[data-action="check"], button[data-action="call"]');
        await expect(hostAction).toBeVisible();
        await hostAction.click();

        await expect(host.getByText("flop", { exact: true })).toBeVisible({ timeout: 10_000 });
        await expect(guest.getByText("flop", { exact: true })).toBeVisible({ timeout: 10_000 });
    } finally {
        await close();
    }
});

test("an unsaved host revision is not published", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser, { failableStorage: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();
        const guestAction = guest.locator(
            'button[data-action="check"], button[data-action="call"]',
        );
        await expect(guestAction).toBeVisible();
        const hostStateBefore = await readGameState(host);
        const guestStateBefore = await readGameState(guest);

        const storageFailureInstalled = await host.evaluate(() => {
            (window as Window & { __failPokerPersistence?: boolean }).__failPokerPersistence = true;
            try {
                localStorage.setItem("poker_game_state", "test");
                return false;
            } catch {
                return true;
            }
        });
        expect(storageFailureInstalled).toBe(true);
        await guestAction.click();

        await expect(host.getByText(/The game could not be saved/)).toBeVisible();
        await host.waitForTimeout(500);
        expect(await readGameState(host)).toBe(hostStateBefore);
        expect(await readGameState(guest)).toBe(guestStateBefore);
    } finally {
        await close();
    }
});

test("four players can act in turn", async ({ browser }) => {
    const contexts = await Promise.all(Array.from({ length: 4 }, () => browser.newContext()));
    const pages = await Promise.all(contexts.map((context) => context.newPage()));
    const [host, second, third, fourth] = pages;

    try {
        const roomCode = await createRoom(host!, "First");
        for (const [index, page] of [second!, third!, fourth!].entries()) {
            await joinRoom(host!, page, roomCode, ["Second", "Third", "Fourth"][index]!, index + 2);
        }

        await host!.getByText("Start Game", { exact: true }).click();
        await expect(fourth!.getByText("Check", { exact: true })).toBeVisible();
        await fourth!.getByText("Check", { exact: true }).click();

        await expect(host!.getByText("Call 10", { exact: true })).toBeVisible();
        await host!.getByText("Call 10", { exact: true }).click();
        await expect(second!.getByText("Call 10", { exact: true })).toBeVisible();
        await second!.getByText("Call 10", { exact: true }).click();
        await expect(third!.getByText("Call 5", { exact: true })).toBeVisible();
        await third!.getByText("Call 5", { exact: true }).click();

        await expect(host!.getByText("flop", { exact: true })).toBeVisible({ timeout: 5_000 });

        await expect(host!.getByText("Check", { exact: true })).toBeVisible();
        await host!.getByText("Check", { exact: true }).click();
        await expect(third!.getByText("Check", { exact: true })).toBeVisible();
        await third!.getByText("Check", { exact: true }).click();
        await expect(fourth!.getByText("Check", { exact: true })).toBeVisible();
        await fourth!.getByText("Check", { exact: true }).click();
        await expect(second!.getByText("Check", { exact: true })).toBeVisible();
        await second!.getByText("Check", { exact: true }).click();

        await expect(host!.getByText("turn", { exact: true })).toBeVisible({ timeout: 5_000 });
    } finally {
        await Promise.all(contexts.map((context) => context.close()));
    }
});

test("digital hole cards arrive without refreshing", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser, { digital: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();

        await expect(host.getByText("Your hand", { exact: true })).toBeVisible({ timeout: 5_000 });
        await expect(guest.getByText("Your hand", { exact: true })).toBeVisible({ timeout: 5_000 });
    } finally {
        await close();
    }
});

test("digital dealer state survives a host refresh", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser, { digital: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();
        const hostHand = host.getByText("Your hand", { exact: true }).locator("..");
        await expect(hostHand).toBeVisible();
        const cardsBeforeRefresh = await hostHand.textContent();

        await host.reload();
        const restoredHand = host.getByText("Your hand", { exact: true }).locator("..");
        await expect(restoredHand).toBeVisible({ timeout: 15_000 });
        expect(await restoredHand.textContent()).toBe(cardsBeforeRefresh);

        await guest.locator('button[data-action="check"], button[data-action="call"]').click();
        await host.locator('button[data-action="check"], button[data-action="call"]').click();
        await expect(host.getByText("flop", { exact: true })).toBeVisible({ timeout: 10_000 });
        await expect(guest.getByText("flop", { exact: true })).toBeVisible({ timeout: 10_000 });
    } finally {
        await close();
    }
});

test("digital hole cards arrive from a Chromium host to a Firefox guest", async () => {
    const hostBrowser = await chromium.launch();
    const guestBrowser = await firefox.launch();

    try {
        const host = await hostBrowser.newPage();
        const guest = await guestBrowser.newPage();
        const roomCode = await createRoom(host, "Host", { digital: true });
        await joinRoom(host, guest, roomCode, "Guest", 2);

        await host.getByText("Start Game", { exact: true }).click();
        await expect(guest.getByText("Your hand", { exact: true })).toBeVisible({ timeout: 5_000 });
    } finally {
        await Promise.all([guestBrowser.close(), hostBrowser.close()]);
    }
});

test("host refresh in the waiting room does not resurrect a departed player", async ({
    browser,
}) => {
    const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext()));
    const [host, departing, staying] = await Promise.all(
        contexts.map((context) => context.newPage()),
    );

    try {
        const roomCode = await createRoom(host!, "Host");
        await joinRoom(host!, departing!, roomCode, "Departing", 2);
        await joinRoom(host!, staying!, roomCode, "Staying", 3);

        await departing!.getByText("Leave Game", { exact: true }).click();
        await expect(host!.getByText("Players (2/10)")).toBeVisible({ timeout: 5_000 });
        await expect(host!.getByText("Departing", { exact: true })).not.toBeVisible();

        await host!.reload();
        await expect(host!.getByText("Waiting Room", { exact: true })).toBeVisible({
            timeout: 15_000,
        });
        await expect(host!.getByText("Staying", { exact: true })).toBeVisible({ timeout: 10_000 });
        await host!.waitForTimeout(1_000);
        await expect(host!.getByText("Players (2/10)")).toBeVisible();
        await expect(host!.getByText("Departing", { exact: true })).not.toBeVisible();
    } finally {
        await Promise.all(contexts.map((context) => context.close()));
    }
});

test("host can fold for an absent player and sit them out between hands", async ({ browser }) => {
    const contexts = await Promise.all(Array.from({ length: 3 }, () => browser.newContext()));
    const [host, second, third] = await Promise.all(contexts.map((context) => context.newPage()));

    try {
        const roomCode = await createRoom(host!, "Host", { digital: true });
        await joinRoom(host!, second!, roomCode, "Second", 2);
        await joinRoom(host!, third!, roomCode, "Third", 3);

        await host!.getByText("Start Game", { exact: true }).click();
        // Hand 1 with 3 players: Second is dealer, Third is SB, Host is BB -> Second acts first.
        await expect(host!.locator("button[data-host-fold]")).toContainText("Fold for Second");
        await host!.locator("button[data-host-fold]").click();

        await expect(third!.locator('button[data-action="fold"]')).toBeVisible();
        await third!.locator('button[data-action="fold"]').click();
        await expect(host!.getByText("New Hand", { exact: true })).toBeVisible({ timeout: 5_000 });

        // Sit out Second before Hand 2 and verify they are skipped.
        const secondId = await host!.evaluate(
            () =>
                (
                    window as Window & {
                        __pokerGameState?: { players: Array<{ id: string; name: string }> };
                    }
                ).__pokerGameState?.players.find((player) => player.name === "Second")?.id,
        );
        expect(secondId).toBeTruthy();
        await host!.locator(`button[data-toggle-sit-out="${secondId}"]`).click();
        await expect(host!.getByText("Sitting out", { exact: true })).toBeVisible();

        await host!.getByText("New Hand", { exact: true }).click();
        await expect(host!.getByText("preflop", { exact: true })).toBeVisible({ timeout: 5_000 });
        const secondActive = await host!.evaluate(
            (id) =>
                (
                    window as Window & {
                        __pokerGameState?: { players: Array<{ id: string; isActive: boolean }> };
                    }
                ).__pokerGameState?.players.find((player) => player.id === id)?.isActive,
            secondId,
        );
        expect(secondActive).toBe(false);
    } finally {
        await Promise.all(contexts.map((context) => context.close()));
    }
});

test("all-in runout advances to showdown in digital mode", async ({ browser }) => {
    const { host, guest, close } = await joinGame(browser, { digital: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();
        await expect(guest.locator('button[data-action="allin"]')).toBeVisible();
        await guest.locator('button[data-action="allin"]').click();

        await expect(host.locator('button[data-action="call"]')).toBeVisible();
        await host.locator('button[data-action="call"]').click();

        await expect(host.getByText("showdown", { exact: true })).toBeVisible({ timeout: 10_000 });
        await expect(guest.getByText("showdown", { exact: true })).toBeVisible({ timeout: 10_000 });
    } finally {
        await close();
    }
});

test("host can resume a closed tab and guests see a clean notice when host ends the game", async ({
    browser,
}) => {
    const { host, guest, roomCode, close } = await joinGame(browser, { digital: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();
        await expect(guest.locator('button[data-action="call"]')).toBeVisible();
        const guestHand = guest.getByText("Your hand", { exact: true }).locator("..");
        await expect(guestHand).toBeVisible({ timeout: 5_000 });

        // While the original host tab is alive, a second tab cannot offer Resume or duplicate the host session.
        const hostContext = host.context();
        const hostSession = await host.evaluate(() => ({
            peerId: sessionStorage.getItem("poker-peer-id"),
            session: sessionStorage.getItem("poker_session"),
        }));
        const secondHostTab = await hostContext.newPage();
        await secondHostTab.goto("./");
        await expect(secondHostTab.getByText("Create Game", { exact: true })).toBeVisible();
        await expect(secondHostTab.locator("button[data-resume-host]")).toHaveCount(0);

        await secondHostTab.evaluate(({ peerId, session }) => {
            if (peerId) sessionStorage.setItem("poker-peer-id", peerId);
            if (session) sessionStorage.setItem("poker_session", session);
        }, hostSession);
        await secondHostTab.goto(`./#/room/${roomCode}`);
        await secondHostTab.reload();
        await expect(
            secondHostTab.getByText("This game is already hosted in another tab."),
        ).toBeVisible();
        await secondHostTab.close();

        // Simulate host closing their tab and two Home tabs seeing Resume; resuming in one blocks stale Discard in the other.
        await host.close();
        await expect(guest.getByText("Reconnecting to host…")).toBeVisible({ timeout: 10_000 });

        const resumedHost = await hostContext.newPage();
        const staleHomeTab = await hostContext.newPage();
        await resumedHost.goto("./");
        await staleHomeTab.goto("./");
        await expect(resumedHost.locator("button[data-resume-host]")).toBeVisible();
        await expect(staleHomeTab.locator("button[data-discard-host]")).toBeVisible();

        await resumedHost.locator("button[data-resume-host]").click();
        await resumedHost.waitForURL(new RegExp(`#/room/${roomCode}$`));

        await staleHomeTab.locator("button[data-discard-host]").click();
        await expect(
            staleHomeTab.getByText("That game is currently active in another tab."),
        ).toBeVisible();
        expect(
            await resumedHost.evaluate(() => localStorage.getItem("poker_game_state")),
        ).toBeTruthy();
        await staleHomeTab.close();

        // Guest reconnects and can continue the exact hand.
        await expect(guest.locator('button[data-action="call"]')).toBeVisible({ timeout: 10_000 });
        await guest.locator('button[data-action="call"]').click();
        await expect(resumedHost.locator('button[data-action="check"]')).toBeVisible({
            timeout: 10_000,
        });

        // Host explicitly ends the game mid-hand: guest sees pot + stacks notice instead of reconnecting.
        await resumedHost.getByText("Leave Game", { exact: true }).click();
        await expect(
            guest.getByText(
                "The host ended the game mid-hand (pot of 20 chips unawarded). Chip stacks are shown below.",
            ),
        ).toBeVisible({ timeout: 10_000 });
        await expect(guest.getByText("Back to Home", { exact: true })).toBeVisible();
        await expect(guest.locator("button[data-action]")).toHaveCount(0);
    } finally {
        await close();
    }
});

test("a guest who closes their tab mid-hand can rejoin their seat with hole cards", async ({
    browser,
}) => {
    const { host, guest, roomCode, close } = await joinGame(browser, { digital: true });

    try {
        await host.getByText("Start Game", { exact: true }).click();
        await expect(guest.locator('button[data-action="call"]')).toBeVisible();
        const guestHand = guest.getByText("Your hand", { exact: true }).locator("..");
        await expect(guestHand).toBeVisible({ timeout: 5_000 });
        const originalHandText = await guestHand.textContent();

        // While the original guest tab is alive, a second tab cannot offer Rejoin or duplicate the seat session.
        const guestContext = guest.context();
        const guestSession = await guest.evaluate(() => ({
            peerId: sessionStorage.getItem("poker-peer-id"),
            session: sessionStorage.getItem("poker_session"),
        }));
        const secondGuestTab = await guestContext.newPage();
        await secondGuestTab.goto(`./#/room/${roomCode}`);
        await expect(secondGuestTab.getByText("Join Game", { exact: true })).toBeVisible();
        await expect(secondGuestTab.locator("button[data-rejoin-seat]")).toHaveCount(0);

        await secondGuestTab.evaluate(({ peerId, session }) => {
            if (peerId) sessionStorage.setItem("poker-peer-id", peerId);
            if (session) sessionStorage.setItem("poker_session", session);
        }, guestSession);
        await secondGuestTab.goto(`./#/room/${roomCode}`);
        await secondGuestTab.reload();
        await expect(
            secondGuestTab.getByText("That seat is already open in another tab."),
        ).toBeVisible();
        await secondGuestTab.close();

        // Simulate guest closing their tab and reopening the room link in a new tab.
        await guest.close();

        const returnedGuest = await guestContext.newPage();
        await returnedGuest.goto(`./#/room/${roomCode}`);
        await expect(returnedGuest.locator("button[data-rejoin-seat]")).toContainText(
            "Rejoin as Guest",
        );
        await returnedGuest.locator("button[data-rejoin-seat]").click();
        await returnedGuest.waitForURL(new RegExp(`#/room/${roomCode}$`));

        await expect(returnedGuest.locator('button[data-action="call"]')).toBeVisible({
            timeout: 10_000,
        });
        const restoredHand = returnedGuest.getByText("Your hand", { exact: true }).locator("..");
        await expect(restoredHand).toBeVisible({ timeout: 10_000 });
        expect(await restoredHand.textContent()).toBe(originalHandText);
    } finally {
        await close();
    }
});
