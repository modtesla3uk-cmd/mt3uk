import re
"""The Laps front page (laps.html, what laps.mt3uk.com/ opens): the hero's buttons for signed-out and signed-in
visitors, and Fastest right now from /track/counts."""
import json
import shutil
import subprocess
from pathlib import Path

from playwright.sync_api import expect

API_HOST = "late-darkness-ebc8.modtesla3uk.workers.dev"
COUNTS = {"success": True, "counts": {"track-board:thruxton:main": 14, "drag-board:santa-pod": 9, "track-board:gone:main": 99},
          "leaders": {"track-board:thruxton:main": [{"car": "Arctic Three", "owner": "Rich", "model": "Model 3", "make": "Tesla", "time": 81.42}],
                      "drag-board:santa-pod": [{"car": "Venom", "owner": "Kit", "model": "Panigale V4", "make": "Ducati", "quarter": 10.84}],
                      "track-board:gone:main": [{"car": "Old", "owner": "Nobody", "time": 70}]}}


def open_home(page, signed_in=False, panels=None, explainer=None):
    def answer(r):
        url = r.request.url
        body = COUNTS if "/track/counts" in url else {"success": True, "panels": panels or {}} if "/laps/panels" in url else {"success": True, "settings": explainer or {}} if "/laps/explainer" in url else {"success": True}
        r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(body))
    page.route("**/%s/**" % API_HOST, answer)
    if signed_in:
        page.add_init_script("localStorage.setItem('mt3ukMyBuildsSession', 'tok'); localStorage.setItem('mt3ukMyBuildsEmail', 'a@example.com')")
    page.goto("/laps.html")


def test_signed_out_visitors_are_asked_to_sign_in(page):
    open_home(page)
    expect(page.locator("#lh-start")).to_have_text("Sign in to start")
    assert page.locator("#lh-start").get_attribute("href") == "signin.html?next=/track.html"
    rows = page.locator("#lh-fast a")
    # Busiest first; a board for a track no longer listed is left out.
    expect(rows).to_have_count(2)
    expect(rows.first).to_contain_text("Thruxton")
    expect(rows.first).to_contain_text("1:21.42")
    assert rows.first.get_attribute("href") == "leaderboards.html?board=thruxton%3Amain"
    expect(rows.nth(1)).to_contain_text("Santa Pod")
    expect(rows.nth(1)).to_contain_text("10.84 s")
    assert rows.nth(1).get_attribute("href") == "leaderboards.html?drag=santa-pod"
    # Seen once: laps.mt3uk.com/ opens Sessions in this browser from now on.
    assert page.evaluate("localStorage.getItem('mt3ukLapsIntroSeen')") == "1"
    # The Laps logo leads to the intro page, unless the member has asked not to see it (see the next test).
    assert page.locator("header .laps-logo").get_attribute("href") == "laps.html"


def test_signed_in_members_go_straight_to_adding_a_session(page):
    open_home(page, signed_in=True)
    expect(page.locator("#lh-start")).to_have_text("Add a session")
    assert page.locator("#lh-start").get_attribute("href") == "track.html?add=1"
    expect(page.locator("#lh-actions")).to_contain_text("Your sessions")


def test_the_homepage_sends_laps_visitors_to_the_laps_front_page():
    from pathlib import Path
    html = (Path(__file__).resolve().parent.parent / "index.html").read_text(encoding="utf-8")
    head = html[:html.index("</head>")]
    assert "location.hostname === 'laps.mt3uk.com'" in head and "/laps.html" in head
    # The intro is the front page; a member who ticked Don't show this next time goes to Sessions.
    assert "localStorage.getItem('mt3ukLapsSkipIntro') === '1'" in head and "'/track.html'" in head


def test_the_redirect_from_the_laps_address_goes_on_to_sessions_only_when_dont_show_is_ticked(page):
    # laps.mt3uk.com/ is redirected to laps.html?start. The front page shows, without ?start, unless the member chose
    # Don't show this next time.
    page.route("**/%s/**" % API_HOST, lambda r: r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                                                         body=json.dumps(COUNTS if "/track/counts" in r.request.url else {"success": True})))
    page.goto("/laps.html?start&utm_source=x#what")
    expect(page.locator("#lh-start")).to_have_text("Sign in to start")
    assert page.evaluate("location.search + location.hash") == "?utm_source=x#what"
    # Signed in does not skip the intro any more. With Don't show this next time ticked, on to Sessions.
    page.evaluate("localStorage.setItem('mt3ukMyBuildsSession', 'x')")
    page.goto("/laps.html?start")
    expect(page.locator("#lh-start")).to_be_visible()
    page.evaluate("localStorage.setItem('mt3ukLapsSkipIntro', '1')")
    page.goto("/laps.html?start&utm_source=x")
    page.wait_for_url("**/track.html?utm_source=x")
    # Opened any other way (Play intro, a shared section), it stays.
    page.evaluate("localStorage.removeItem('mt3ukLapsSkipIntro')")
    page.goto("/laps.html")
    expect(page.locator("#lh-start")).to_be_visible()
    assert page.url.endswith("/laps.html")


def test_play_intro_is_a_worded_link_in_the_footer_not_the_header(page):
    from test_track_page import FakeWorker, open_page
    open_page(page, FakeWorker())
    assert page.locator("header #tp-play-intro").count() == 0
    link = page.locator("footer #tp-play-intro")
    expect(link).to_have_text("Play intro")
    assert link.get_attribute("href") == "laps.html"


def test_the_header_icons_are_in_the_page_before_any_script_runs(page):
    """The bell, Sessions, Leaderboard and Home icons are in the header markup, so they do not pop in after load.
    Messages and Profile are rows in the menu on Laps, and My Garage too."""
    page.route("**/js/notify-bell.js*", lambda r: r.abort())
    page.route("**/js/messenger.js*", lambda r: r.abort())
    page.goto("/track.html")
    for i in ("nav-bell", "nav-sessions", "nav-leaders", "nav-home"):
        assert page.locator("#" + i).count() == 1, i
    for i in ("nav-chat", "nav-profile"):
        assert page.locator("#navlinks #" + i).count() == 1, i
    assert page.locator("#nav-garage").count() == 0, "My Garage is in the menu on Laps, not the header"
    assert page.locator("#nav-home").get_attribute("href") == "laps.html"
    box = page.locator("#nav-home").bounding_box()
    assert box["height"] >= 44 or page.viewport_size["width"] > 780


def test_a_slow_sessions_page_shows_a_spinner_then_a_note_and_refresh(page):
    """Sessions shows a spinner while it loads; when the worker is slow a note appears, then a Refresh button."""
    from test_track_page import FakeWorker, open_page
    fake = FakeWorker()
    page.add_init_script("window.MT3UK_SLOW_MS = 300;")
    open_page(page, fake)
    # The garage never answers (this route is added after the fake worker's, so it is asked first).
    page.route("**/%s/my-builds" % API_HOST, lambda route: None)
    page.reload()
    expect(page.locator("#tp-loading .tp-spinner")).to_be_visible()
    expect(page.locator("#tp-loading-slow")).to_contain_text("taking a little longer", timeout=3000)
    expect(page.locator("#tp-loading [data-refresh]")).to_be_visible(timeout=3000)


def test_what_laps_does_comes_first_then_the_lap_timers_then_track_mode_and_no_evs_band(page):
    """Under the hero (which ends with Sessions are private until you choose to share them) comes What Laps does, then
    Works with your lap timer, then Tesla Track Mode (Fastest right now stays in the file but is off the front page);
    the EVs band at the foot is gone, the hero already says Any car,
    any make."""
    open_home(page)
    ids = page.evaluate("[...document.querySelectorAll('main > section')].map(s => s.id)")
    assert ids[:3] == ["timers", "trackmode", "fastest"] and "any-make" not in ids and "free" not in ids, ids
    expect(page.locator(".lh-hero .lh-how h2")).to_have_text("How it works")
    expect(page.locator(".lh-hero .lh-how li")).to_have_count(3)
    page.locator("#lh-fast a").first.wait_for(state="attached")
    expect(page.locator("main .mt3uk-share-dot")).to_have_count(0)


def test_track_mode_has_its_own_section_and_fastest_right_now_is_off_the_front_page(page):
    open_home(page)
    expect(page.locator("#trackmode")).to_be_visible()
    expect(page.locator("#trackmode h2")).to_contain_text("Tesla Track Mode")
    expect(page.locator("#trackmode .lh-card")).to_have_count(6)
    expect(page.locator("#fastest")).to_be_hidden()
    expect(page.locator(".lh-hero .lh-how")).to_contain_text("Export the file")
    expect(page.locator(".lh-makes")).to_have_count(0)


def test_the_track_day_venues_page_shows_each_tracks_laps_times_and_more_tracks(page):
    """js/laps-strip.js on track-day-venues.html: each venue's boards on Laps (fastest, who, how many cars) with
    See the leaderboard and Add your session, an invitation where nothing is shared yet, and the other tracks."""
    page.route("**/%s/**" % API_HOST, lambda r: r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                                                         body=json.dumps(COUNTS if "/track/counts" in r.request.url else {"success": True})))
    page.goto("/track-day-venues.html")
    thruxton = page.locator("[data-laps-venue='thruxton']")
    expect(thruxton.locator(".ls-head b")).to_have_text("Thruxton on Laps")
    expect(thruxton.locator(".ls-rows a")).to_have_count(1)
    expect(thruxton.locator(".ls-rows a")).to_contain_text("1:21.42")
    expect(thruxton.locator(".ls-rows a")).to_contain_text("Rich, Arctic Three")
    assert thruxton.locator(".ls-rows a").get_attribute("href") == "leaderboards.html?board=thruxton%3Amain"
    # Laps is an early preview: the heading says so and, signed out, the invitation is to join it, with a note on
    # what the preview is, not Add your session.
    expect(thruxton.locator(".ls-head .early-badge")).to_have_text("Early preview")
    expect(thruxton.get_by_role("link", name="Join the early preview")).to_have_attribute("href", "laps-signin.html")
    expect(thruxton.locator("[data-laps-preview]")).to_contain_text("Anyone can browse the leaderboards")
    expect(thruxton.get_by_role("link", name="Add your session")).to_have_count(0)
    # Nothing shared at Snetterton yet: an invitation to be the first.
    expect(page.locator("[data-laps-venue='snetterton'] .ls-empty")).to_contain_text("be the first")
    # More tracks on Laps: the other boards, not the venues already on the page.
    more = page.locator("[data-laps-more] .ls-rows a")
    expect(more).to_have_count(1)
    expect(more.first).to_contain_text("Santa Pod")
    expect(more.first).to_contain_text("10.84 s")


def answer_with_access(page, access):
    def reply(r):
        url = r.request.url
        body = COUNTS if "/track/counts" in url else {"success": True, "access": access} if "/track/access" in url else {"success": True}
        r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(body))
    page.route("**/%s/**" % API_HOST, reply)
    page.add_init_script("localStorage.setItem('mt3ukMyBuildsSession', 'tok'); localStorage.setItem('mt3ukMyBuildsEmail', 'a@example.com')")


def test_members_with_early_access_are_asked_to_add_their_session(page):
    answer_with_access(page, "approved")
    page.goto("/track-day-venues.html")
    thruxton = page.locator("[data-laps-venue='thruxton']")
    expect(thruxton.get_by_role("link", name="Add your session")).to_have_attribute("href", "track.html?add=1")
    expect(thruxton.locator("[data-laps-preview]")).to_be_hidden()
    page.goto("/track-day-on-the-day.html")
    expect(page.locator("#after-the-day").get_by_role("link", name="Add a session")).to_be_visible()
    page.goto("/leaderboards.html")
    expect(page.locator("#lb-add-session")).to_have_text("Add a session")
    expect(page.locator("#lb-preview")).to_be_hidden()
    # On a phone it keeps its words, as on Sessions, at the same width as My Sessions.
    page.set_viewport_size({"width": 390, "height": 800})
    b = page.locator("#lb-add-session").bounding_box()
    assert abs(b["height"] - 40) < 2 and b["width"] > 250, b
    # At 320px it keeps its words too.
    page.set_viewport_size({"width": 320, "height": 800})
    b = page.locator("#lb-add-session").bounding_box()
    # My Sessions is in the bottom bar on a phone, so Add a session only has to keep its words and fit the screen.
    assert abs(b["height"] - 40) < 2 and b["width"] > 250 and b["x"] >= 0 and b["x"] + b["width"] <= 320 + 1, b


def test_members_waiting_for_early_access_are_told_they_are_on_the_list(page):
    answer_with_access(page, "pending")
    page.goto("/track-day-on-the-day.html")
    card = page.locator("#after-the-day")
    expect(card.get_by_role("link", name="You’re on the list")).to_have_attribute("href", "track.html")
    expect(card.locator("[data-laps-preview]")).to_contain_text("on the early preview list")
    expect(card.get_by_role("link", name="Add a session")).to_have_count(0)


def test_the_leaderboard_invites_members_without_early_access_to_join(page):
    """leaderboards.html is open to everyone; adding a session is for early testers, so a member who has not asked
    sees Join the early preview (to Sessions and its request form) and a note on what the preview is."""
    answer_with_access(page, "none")
    page.goto("/leaderboards.html")
    expect(page.locator("#lb-add-session")).to_have_text("Join preview")
    expect(page.locator("#lb-add-session")).to_have_attribute("href", "track.html")
    expect(page.locator("#lb-preview")).to_contain_text("Ask for a place")


def test_a_visitor_to_the_leaderboard_sees_join_the_early_preview_the_height_of_my_sessions(page):
    """Signed out: Join the early preview (to the Laps sign-up) is the same height as My Sessions on desktop, on the What is
    the Leaderboard? row at the right, the
    note no longer asks them to join a list, and What is the Leaderboard? says what is there once the preview ends."""
    def reply(r):
        body = COUNTS if "/track/counts" in r.request.url else {"success": True}
        r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(body))
    page.route("**/%s/**" % API_HOST, reply)
    page.set_viewport_size({"width": 1280, "height": 900})
    page.goto("/leaderboards.html?type=track")
    join = page.locator("#lb-add-session")
    expect(join).to_have_text("Join preview")
    expect(join).to_have_attribute("href", "laps-signin.html")
    expect(page.locator("#lb-preview")).to_have_text("Early preview. Anyone can browse the leaderboards. Adding your own laps is open to early testers while we finish Laps.")
    mine, j = page.locator("#lb-my-sessions").bounding_box(), join.bounding_box()
    # On desktop My Sessions sits at the top right with Join preview under it, in the same column and the same size.
    # What is the Leaderboard? opens from the ? button by the title (css/laps-heading.css), so it is not in the slots.
    assert abs(j["x"] - mine["x"]) <= 2 and j["y"] >= mine["y"] + mine["height"] - 2 and abs(j["height"] - mine["height"]) <= 2, (mine, j)
    assert not join.evaluate("e => e.scrollWidth > e.clientWidth")
    page.locator(".lh-title .tp-what-q").first.click()
    expect(page.locator("#lb-what .tp-what-list li")).to_have_count(4)
    expect(page.locator("#lb-what")).to_contain_text("once the preview ends, every member can upload a session")


def test_the_admins_own_early_preview_note_is_used(page):
    def reply(r):
        url = r.request.url
        body = COUNTS if "/track/counts" in url else {"success": True, "copy": {"previewOut": "Testers only for now. Join the list."}} if "/track/copy" in url else {"success": True}
        r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(body))
    page.route("**/%s/**" % API_HOST, reply)
    page.goto("/track-day-venues.html")
    expect(page.locator("[data-laps-venue='thruxton'] [data-laps-preview]")).to_have_text("Early preview. Testers only for now. Join the list.")


def test_nothing_is_said_about_the_preview_once_laps_is_open_to_all(page):
    def reply(r):
        url = r.request.url
        body = COUNTS if "/track/counts" in url else {"success": True, "preview": False} if "/laps/signin" in url else {"success": True, "access": "none"}
        r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"}, body=json.dumps(body))
    page.route("**/%s/**" % API_HOST, reply)
    page.goto("/track-day-venues.html")
    thruxton = page.locator("[data-laps-venue='thruxton']")
    expect(thruxton.get_by_role("link", name="Add your session")).to_be_visible()
    expect(thruxton.locator("[data-laps-preview]")).to_be_hidden()
    expect(thruxton.locator(".early-badge")).to_have_count(0)


def test_the_homepage_sessions_tile_shows_the_fastest_time_on_laps(page):
    page.route("**/%s/**" % API_HOST, lambda r: r.fulfill(status=200, content_type="application/json", headers={"Access-Control-Allow-Origin": "*"},
                                                         body=json.dumps(COUNTS if "/track/counts" in r.request.url else {"success": True})))
    page.goto("/index.html")
    expect(page.locator(".hp-cat[data-cat='sessions'] .hp-cat-meta")).to_have_text("Lap analysis and leaderboards")



def test_skip_intro_collapses_the_video_so_the_page_moves_up_and_show_intro_brings_it_back(page):
    """Skip intro sits above the video and collapses it, so the words and buttons move up; Show intro brings it back."""
    page.set_viewport_size({"width": 390, "height": 844})
    open_home(page)
    heading = page.locator(".lh-hero h1")
    assert heading.bounding_box()["width"] <= 1, "the heading is hidden while the intro plays"
    box = page.locator("#lh-reel-box")
    actions = page.locator("#lh-actions")
    expect(box).to_be_visible()
    before = actions.bounding_box()["y"]
    page.locator("#lh-reel-skip").click()
    expect(box).to_be_hidden()
    expect(page.locator("#lh-reel-skip")).to_have_text("Show intro")
    expect(page.locator("#lh-reel-skip")).to_have_attribute("aria-expanded", "false")
    expect(heading).to_be_visible()
    assert heading.bounding_box()["width"] > 100, "with the intro skipped the heading shows"
    assert actions.bounding_box()["y"] < before, "the page moves up once the video is skipped"
    page.locator("#lh-reel-skip").click()
    expect(box).to_be_visible()
    expect(page.locator("#lh-reel-skip")).to_have_text("Skip intro")
    # Skip intro is for phones: on a desktop there is no skip control, and the video stays beside the words
    page.set_viewport_size({"width": 1240, "height": 900})
    expect(page.locator("#lh-reel-skip")).to_be_hidden()
    expect(box).to_be_visible()


def test_the_intro_has_a_share_button_that_shares_the_laps_share_page(page):
    """The Share button beside the intro's buttons opens the share panel for the Laps share page (its picture and words)."""
    open_home(page)
    button = page.locator("#lh-share")
    expect(button).to_be_visible()
    button.click()
    whatsapp = page.locator('a[data-channel="whatsapp"]').first
    whatsapp.wait_for(state="attached")
    from urllib.parse import unquote
    href = unquote(whatsapp.get_attribute("href"))
    assert "https://laps.mt3uk.com/share/section/laps.html" in href, href
    assert "Every lap, mapped and measured on Laps by MT3UK" in href, href


def test_the_front_page_heading_is_for_screen_readers_only_and_has_no_share_button(page):
    """The Every lap, mapped and measured heading is not shown on the front page any more: it stays in the page for screen
    readers, with no share button on it."""
    open_home(page)
    heading = page.locator(".lh-hero h1")
    expect(heading).to_have_text("Every lap, mapped and measured.")
    assert heading.bounding_box()["width"] <= 1
    expect(page.locator(".lh-hero h1 .mt3uk-share-dot")).to_have_count(0)


def test_every_explainer_sound_plays_without_an_error(page):
    open_home(page)
    page.evaluate("""() => new Promise(resolve => {
        const errs = [];
        window.addEventListener('error', e => errs.push(String(e.message)));
        const el = document.createElement('div');
        el.style.width = '480px';
        document.body.appendChild(el);
        const styles = Object.keys(window.MT3UKExplainer.SOUNDS).filter(s => s !== 'silent');
        let i = 0;
        const next = () => {
            if (i >= styles.length) { window.__soundErrors = errs; resolve(errs); return; }
            const inst = window.MT3UKExplainer.mount(el, { soundStyle: styles[i], sound: true }, { autoplay: true });
            inst.seek(0.2);
            const btn = el.querySelector('.lxe-sound');
            btn.click();
            setTimeout(() => {
                inst.seek(3.1); inst.set({ soundStyle: styles[i], sound: true });
                setTimeout(() => { inst.destroy(); i += 1; next(); }, 300);
            }, 400);
        };
        next();
    })""")
    assert page.evaluate("window.__soundErrors") == []
    assert page.evaluate("Object.keys(window.MT3UKExplainer.SOUNDS).length") == 7
    # Silent offers no Sound button at all.
    silent = page.evaluate("() => { const el = document.createElement('div'); document.body.appendChild(el); window.MT3UKExplainer.mount(el, { soundStyle: 'silent' }, { autoplay: false }); return el.querySelectorAll('.lxe-sound').length; }")
    assert silent == 0


def test_the_laps_reel_is_the_intro_video_beside_the_words_and_free_to_access_sits_under_them(page):
    """The reel (images/laps/laps-reel.mp4) is the intro video in the right column, and the Free to access panel is in the left
    column under the words. On a phone the reel comes after the buttons and before the Free panel. No animated map is mounted."""
    open_home(page)
    expect(page.locator(".lh-hero [data-laps-explainer]")).to_have_count(0)
    video = page.locator(".lh-hero .lh-reel video:not(.lh-reel-dark)")
    expect(video).to_have_attribute("src", "images/laps/laps-reel.mp4?v=9")
    expect(video).to_have_attribute("poster", "images/laps/laps-reel-poster.jpg?v=9")
    dark = page.locator(".lh-hero .lh-reel video.lh-reel-dark")
    expect(dark).to_have_attribute("src", "images/laps/laps-reel-dark.mp4?v=3")
    assert page.evaluate("getComputedStyle(document.querySelector('.lh-hero .lh-reel video.lh-reel-dark')).display") == "none", "the recoloured video is only shown in dark mode"
    assert video.get_attribute("loop") is None, "the intro plays once and stops on the end card"
    assert video.get_attribute("autoplay") is None and video.get_attribute("muted") is None, "the intro waits for a tap, and plays with sound"
    assert page.evaluate("document.querySelector('.lh-reel-video').volume") == 0.4, "the intro starts at a lower volume, and its volume control is the native one"
    assert not page.evaluate("document.querySelector('.lh-reel-video').controlsList.contains('nofullscreen')"), "the intro can go full screen"
    page.set_viewport_size({"width": 1240, "height": 1000})
    copy = page.locator(".lh-hero .lh-copy").bounding_box()
    reel = page.locator(".lh-hero .lh-reel").bounding_box()
    free = page.locator(".lh-hero #free").bounding_box()
    wrap = page.locator(".lh-hero .wrap").bounding_box()
    assert reel["x"] >= copy["x"] + copy["width"] - 1, (reel, copy)
    assert reel["y"] <= copy["y"] + 2, "the video sits at the top, beside the words"
    assert abs(free["x"] - copy["x"]) <= 1 and free["x"] + free["width"] >= reel["x"] + reel["width"] - 1, f"Free to access spans from the words across to the video: {free} {copy} {reel}"
    assert free["y"] >= copy["y"] + copy["height"] - 1, "Free to access comes under the words and the video"
    page.set_viewport_size({"width": 390, "height": 844})
    actions_y = page.locator("#lh-actions").bounding_box()["y"]
    reel_y = page.locator(".lh-hero .lh-reel").bounding_box()["y"]
    free_y = page.locator(".lh-hero #free").bounding_box()["y"]
    assert reel_y < actions_y < free_y, (reel_y, actions_y, free_y)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


def test_the_sound_fades_out_in_the_second_before_the_end_card(page):
    """The sound is full until a second before the end card, falls to silence as it begins, and is full again when the
    animation loops back to the start."""
    open_home(page)
    fade = lambda t: page.evaluate("t => window.MT3UKExplainer.soundFadeAt(t)", t)
    assert fade(0) == 1 and fade(14.1) == 1
    assert abs(fade(14.7) - 0.5) < 0.01
    assert fade(15.2) == 0 and fade(16.9) == 0
    assert fade(0.5) == 1


def test_the_laps_promo_sits_beside_the_latest_interview_in_a_row_that_swipes(page):
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("/index.html")
    row = page.locator(".hp-next-row")
    expect(row).to_have_count(1)
    promo = row.locator(".hp-laps-promo")
    expect(promo).to_contain_text("Laps by MT3UK")
    expect(promo.locator(".hp-laps-btn")).to_have_text("Open Laps")
    expect(promo.locator("a.hp-laps-btn")).to_have_attribute("href", "laps.html")
    assert promo.evaluate("e => e.tagName") == "DIV"
    assert row.evaluate("e => getComputedStyle(e).overflowX") == "auto"
    expect(page.locator(".hp-cat-laps")).to_have_count(0)


def test_the_intro_has_no_dont_show_tick_box_and_the_logo_still_opens_it(page):
    """Signed-in members are not sent to the intro, so the Don't show this page next time box is gone."""
    page.route("**/*", lambda route: route.abort() if "workers.dev" in route.request.url else route.continue_())
    page.goto("/laps.html")
    expect(page.locator("#lh-skip")).to_have_count(0)
    expect(page.get_by_text("Don\u2019t show this page next time")).to_have_count(0)
    expect(page.locator("header .laps-logo")).to_have_attribute("href", "laps.html")


def test_a_new_member_is_welcomed_by_name_with_a_guide_on_the_intro_page(page):
    page.route("**/*", lambda route: route.abort() if "workers.dev" in route.request.url else route.continue_())
    page.add_init_script("try { localStorage.setItem('mt3ukMyBuildsFirstName', 'Richard HC'); } catch (e) {}")
    page.goto("/laps.html?welcome=1")
    expect(page.locator("#lh-welcome")).to_be_visible()
    expect(page.locator("#lh-welcome-title")).to_have_text("Welcome, Richard")
    expect(page.locator(".lh-welcome-steps li")).to_have_count(4)
    assert "welcome" not in page.url
    page.locator("#lh-welcome-close").click()
    expect(page.locator("#lh-welcome")).to_be_hidden()


def test_a_skipped_intro_stays_skipped_on_the_next_visit(page):
    """Skip intro is remembered in the browser: the next visit to Laps opens with the words and buttons first."""
    page.set_viewport_size({"width": 390, "height": 844})
    page.goto("/laps.html")
    expect(page.locator("#lh-reel-skip")).to_have_text("Skip intro")
    page.locator("#lh-reel-skip").click()
    expect(page.locator("#lh-reel-skip")).to_have_text("Show intro")
    page.goto("/laps.html")
    expect(page.locator("#lh-reel-skip")).to_have_text("Show intro")
    page.locator("#lh-reel-skip").click()
    page.goto("/laps.html")
    expect(page.locator("#lh-reel-skip")).to_have_text("Skip intro")


def test_in_the_laps_app_the_status_bar_icons_are_asked_to_be_white(page):
    """In the Laps app the page asks the app's SystemBars plugin for white status bar icons, because behind them is the
    dark green band (light mode) or the dark header (dark mode): style 'DARK' in Capacitor's terms. It asks again once the
    page has loaded. (The app itself also sets them, in MainActivity.)"""
    page.add_init_script("""window.__sb = []; window.Capacitor = { Plugins: { SystemBars: {
      setStyle: (o) => { window.__sb.push(o); return Promise.resolve(); } } } };""")
    page.goto("/leaderboards.html")
    page.wait_for_load_state("load")
    calls = page.evaluate("window.__sb")
    assert len(calls) >= 2, calls
    assert all(c == {"style": "DARK", "bar": "StatusBar"} for c in calls), calls


def test_a_signed_out_visitor_can_switch_dark_mode_from_the_footer_on_every_laps_page(browser, base_url):
    """The Laps footer has Dark mode (or Light mode) on every Laps page, signed in or not, on a desktop and a phone, so a
    visitor who is not signed in can switch too (the intro's button is phone only, and Profile needs a sign-in). The choice
    is the same one the intro and Profile keep, so it holds on the next page. A page without the mode script does not show it."""
    for size in ({"width": 1280, "height": 800}, {"width": 390, "height": 844}):
        ctx = browser.new_context(base_url=base_url, viewport=size)
        ctx.route("**/*workers.dev/**", lambda route: route.fulfill(status=200, content_type="application/json", body='{"success": false}'))
        page = ctx.new_page()
        for name in ("track.html", "leaderboards.html", "favourites.html", "my-analysis.html", "laps.html", "laps-signin.html"):
            page.goto("/" + name)
            page.evaluate("localStorage.removeItem('mt3ukColourMode')")
            page.reload()
            btn = page.locator("footer #lf-mode")
            btn.scroll_into_view_if_needed()
            expect(btn).to_be_visible()
            expect(btn).to_have_text("Dark mode")
            assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "light", name
            btn.click()
            assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "dark", name
            expect(btn).to_have_text("Light mode")
            assert page.evaluate("localStorage.getItem('mt3ukColourMode')") == "dark", name
            page.reload()
            assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "dark", name
            page.locator("footer #lf-mode").click()
            assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "light", name
        ctx.close()


def test_the_desktop_intro_is_fuller_and_the_dark_video_matches_the_page(browser, base_url):
    """From 901px wide the intro has larger type and buttons (on two rows), a reel of about 460px with the words centred beside it so
    the two columns end about level, and Free to access as two columns of cards. A phone keeps its own layout. The dark reel
    and its poster have their blacks lifted to the page's own colour, so there is no darker box (it keeps its sound)."""
    ctx = browser.new_context(base_url=base_url, viewport={"width": 1440, "height": 900})
    ctx.route("**/*workers.dev/**", lambda route: route.fulfill(status=200, content_type="application/json", body='{"success": false}'))
    page = ctx.new_page()
    page.goto("/laps.html")
    page.locator(".lh-reel-video").first.wait_for()
    actions = page.locator(".lh-hero .tp-actions .btn")
    tops = [actions.nth(i).bounding_box()["y"] for i in range(actions.count()) if actions.nth(i).is_visible()]
    assert len(tops) >= 3 and len(set(round(t) for t in tops)) <= 2, tops  # the buttons wrap onto at most two rows
    assert page.evaluate("parseFloat(getComputedStyle(document.querySelector('.lh-hero p')).fontSize)") >= 17
    reel = page.locator(".lh-reel").bounding_box()
    assert 450 <= reel["width"] <= 470, reel
    copy = page.locator(".lh-hero .lh-copy").bounding_box()
    assert abs((copy["y"] + copy["height"] / 2) - (reel["y"] + reel["height"] / 2)) < 80, (copy, reel)  # centred beside the reel
    cols = page.evaluate("getComputedStyle(document.querySelector('.lh-free-list')).gridTemplateColumns.split(' ').length")
    assert cols == 2, cols
    ctx.close()
    phone = browser.new_context(base_url=base_url, viewport={"width": 390, "height": 844})
    phone.route("**/*workers.dev/**", lambda route: route.fulfill(status=200, content_type="application/json", body='{"success": false}'))
    p = phone.new_page()
    p.goto("/laps.html")
    p.locator(".lh-free-list").wait_for(state="attached")
    assert p.evaluate("getComputedStyle(document.querySelector('.lh-free-list')).gridTemplateColumns.split(' ').length") == 1
    assert p.locator(".lh-reel").bounding_box()["width"] <= 345
    phone.close()
    # The dark reel's poster and first frame are the page's colour (rgb 20, 22, 24) where the picture is empty.
    from PIL import Image
    root = Path(__file__).resolve().parent.parent
    poster = Image.open(root / "images/laps/laps-reel-dark-poster.jpg").convert("RGB")
    assert all(abs(a - b) <= 3 for a, b in zip(poster.getpixel((6, 6)), (20, 22, 24))), poster.getpixel((6, 6))
    if shutil.which("ffprobe"):
        streams = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(root / "images/laps/laps-reel-dark.mp4")], capture_output=True, text=True).stdout.split()
        assert "video" in streams and "audio" in streams, streams


def test_favourites_has_no_preferences_card_the_footer_switch_does_that_job(page):
    """Favourites once carried a Preferences card with a Dark mode button (only a signed-in Profile should). The footer has
    the switch on every Laps page now, so the card is gone from Favourites and Profile keeps its Preferences tab."""
    page.route("**/*workers.dev/**", lambda route: route.fulfill(status=200, content_type="application/json", body='{"success": false}'))
    page.goto("/favourites.html")
    expect(page.locator("footer #lf-mode")).to_be_visible()
    expect(page.locator("#pf-prefs")).to_have_count(0)
    expect(page.get_by_role("heading", name="Preferences")).to_have_count(0)


def test_on_profile_the_laps_footer_switch_is_named_for_the_mode_and_works(browser):
    """Profile and My Garage swap the Laps footer in on laps.mt3uk.com (here a second local address). Its Dark mode or Light
    mode switch is named for the mode the page is in and changes the page, and Profile's own Preferences button follows the
    same setting at once."""
    ctx = browser.new_context(base_url="http://127.0.0.1:8123", viewport={"width": 390, "height": 844})
    ctx.route("**/*workers.dev/**", lambda route: route.fulfill(status=200, content_type="application/json", body='{"success": false}'))
    ctx.add_init_script("window.MT3UK_SITES = { laps: ['127.0.0.1'] }; try { if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('mt3ukColourMode', 'dark'); } } catch (e) {}")
    page = ctx.new_page()
    page.goto("/profile.html")
    btn = page.locator("footer #lf-mode")
    btn.scroll_into_view_if_needed()
    expect(btn).to_have_text("Light mode")  # it is dark already, so the switch offers light
    assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "dark"
    btn.click()
    assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "light"
    expect(btn).to_have_text("Dark mode")
    expect(page.locator("#pf-mode")).to_have_text("Dark mode: off")
    page.locator("#pf-mode").click()
    assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "dark"
    expect(btn).to_have_text("Light mode")
    expect(page.locator("#pf-mode")).to_have_text("Dark mode: on")
    ctx.close()


def test_the_dark_bottom_menu_is_lighter_than_black_with_gold_icons(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode', 'dark');")
    page.set_viewport_size({"width": 412, "height": 860})
    page.goto("/leaderboards.html")
    bar = page.locator(".laps-tabs")
    expect(bar).to_be_visible()
    assert page.evaluate("() => getComputedStyle(document.querySelector('.laps-tabs')).backgroundColor") == "rgb(30, 33, 36)"
    assert page.evaluate("() => getComputedStyle(document.querySelector('.laps-tabs a svg')).stroke") == "rgb(245, 197, 66)"
    assert page.evaluate("() => getComputedStyle(document.querySelector('.laps-tabs a')).fontWeight") == "500"


def test_the_bulbs_box_is_dark_grey_in_dark_mode_not_the_themes_green(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode', 'dark'); localStorage.setItem('mt3ukTheme', JSON.stringify({main: 'gold', laps: 'gold'}));")
    page.set_viewport_size({"width": 412, "height": 900})
    page.goto("/leaderboards.html")
    page.locator(".laps-tip-bulbbtn").first.click()
    body = page.locator("#laps-tip-body")
    expect(body).to_be_visible()
    assert page.evaluate("() => getComputedStyle(document.getElementById('laps-tip-body')).backgroundColor") == "rgb(30, 33, 36)"


def test_the_desktop_intro_has_a_framed_animation_card_and_two_rows_of_buttons(page):
    page.set_viewport_size({"width": 1200, "height": 900})
    page.goto("/laps.html?nostart")
    reel = page.locator(".lh-reel")
    expect(reel).to_be_visible()
    box = reel.bounding_box()
    assert 440 <= box["width"] <= 470, box
    assert page.evaluate("() => getComputedStyle(document.querySelector('.lh-reel-box')).overflow") == "hidden"
    assert page.evaluate("() => getComputedStyle(document.querySelector('.lh-reel-box')).borderTopWidth") == "1px"
    # The four buttons wrap onto two rows instead of squeezing the animation.
    tops = page.evaluate("() => Array.from(document.querySelectorAll('.lh-hero .tp-actions .btn')).filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().top))")
    assert len(set(tops)) == 2, tops


def test_the_new_pill_is_gold_with_dark_words_in_dark_mode(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode','dark');")
    page.goto("/laps.html")
    page.evaluate("""() => { const s = document.createElement('section'); s.className = 'lh-sec';
        s.innerHTML = '<span class="lh-new" id="t-new">New</span>'; document.body.appendChild(s); }""")
    c = page.locator("#t-new").evaluate("e => { const s = getComputedStyle(e); return [s.backgroundColor, s.color]; }")
    assert c == ["rgb(245, 197, 66)", "rgb(17, 17, 17)"]


def test_the_leaderboard_table_headings_sit_on_a_dark_strip_in_dark_mode(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode','dark');")
    page.goto("/leaderboards.html")
    page.evaluate("""() => { const d = document.createElement('div'); d.className = 'lb-head'; d.id = 't-head';
        d.textContent = 'Driver and car'; document.body.appendChild(d); }""")
    bg = page.locator("#t-head").evaluate("e => getComputedStyle(e).backgroundColor")
    assert bg == "rgb(30, 33, 36)"


def test_the_garage_track_mode_and_laps_sign_in_pages_follow_dark_mode(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode','dark');")
    for path in ("/my-builds.html", "/track-mode.html", "/laps-signin.html", "/delete-account.html"):
        page.goto(path)
        page.wait_for_timeout(500)
        assert page.evaluate("document.documentElement.getAttribute('data-mode')") == "dark", path
        bg = page.evaluate("getComputedStyle(document.querySelector('header')).backgroundColor")
        assert bg == "rgb(30, 33, 36)", (path, bg)


def test_the_sessions_list_date_heading_has_no_box_and_the_rank_pill_is_dark_in_dark_mode(page):
    page.add_init_script("localStorage.setItem('mt3ukColourMode','dark');")
    page.goto("/track.html")
    page.wait_for_timeout(500)
    page.evaluate("""() => { const e = document.createElement('em'); e.className = 'tp-rank tp-rank-n'; e.id = 't-rank';
        e.textContent = '11th of 24'; document.body.appendChild(e); }""")
    assert page.locator("#t-rank").evaluate("e => getComputedStyle(e).backgroundColor") == "rgb(42, 46, 51)"
