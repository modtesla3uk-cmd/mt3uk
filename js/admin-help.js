/*
  Help for the admin pages (admin.html and track-admin.html): a small "?" beside each panel title and beside the
  controls that are not obvious. It opens a popover saying what the panel or control is for and what each option
  does (and does not do), so the busy pages can be used without remembering it all.

  HELP is keyed by element id. A panel is a <details id="...-wrap">: its "?" goes at the end of the panel title. Any other
  id (a button or a switch) gets its "?" straight after it. Each entry is { t: title, p: what it is for, i: [[option, what
  it does], ...] }. The buttons are added once, and again for anything the pages draw later.
*/
(function () {
  var HELP = {
    // ---------------------------------------------------------------- the top of both pages
    'load-btn': { t: 'Load', p: 'Brings up every panel using the admin key typed in the box.', i: [
      ['The key', 'It is kept for this tab only, unless Remember the key on this device is switched on.'],
      ['Admin viewer', 'Entering the key also leaves a month-long admin viewer token in this browser, so unpublished events and Owner Interviews open for you here. Changing the admin key ends every one of them.']
    ] },
    'refresh-btn': { t: 'Refresh', p: 'Loads every panel again from the server without leaving the page. It changes nothing.' },
    'alerts-bell': { t: 'Bell', p: 'Shows or hides the notification bell at the top of the admin pages.', i: [
      ['On', 'The bell counts what is waiting for you (claims, requests, reports, new sessions) and opens the panel it belongs to.'],
      ['Off', 'The bell is hidden on admin.html and track-admin.html. Nothing is lost: the items are still in their panels.']
    ] },
    'alerts-email': { t: 'Email', p: 'Controls the emails MT3UK gets whenever something needs you.', i: [
      ['On', 'Every new claim, request, sign-up, report or session is emailed to MT3UK as well as shown on the bell.'],
      ['Off', 'Those emails stop. Emails to members (sign-in links, approvals, messages) are not affected.'],
      ['Push', 'Push notifications to a device still go out whatever this says.']
    ] },
    'alerts-sessions': { t: 'New sessions', p: 'Turns the whole new-session alert off or on.', i: [
      ['On', 'Each session a member saves is listed on the New sessions panel, counted on the bell and emailed.'],
      ['Off', 'Nothing is listed, counted or emailed for new sessions. The Bell and Email switches still apply on top of this one.']
    ] },
    'alerts-push': { t: 'Push on this device', p: 'Sends the alerts to this device as notifications, even when the page is closed.', i: [
      ['Per device', 'It is off until you switch it on, and each device is set separately.'],
      ['iPhone', 'On an iPhone it only works from the installed Admin app.']
    ] },
    'alerts-keep': { t: 'Remember the key on this device', p: 'Keeps the admin key on this device so the page opens ready, including the installed app.', i: [
      ['Careful', 'Anyone who can use this device can then open the admin pages. Leave it off on a shared or borrowed computer.']
    ] },
    'alerts-install': { t: 'Install', p: 'Installs this page as its own app on this device, so it opens in its own window with its own icon.', i: [
      ['Android', 'Chrome installs the admin apps from admin.mt3uk.com, so the button takes you there.']
    ] },

    // ---------------------------------------------------------------- admin.html: gallery and builds
    'pending-wrap': { t: 'Pending claims', p: 'Members who have asked to take ownership of a photo in the gallery. Each card shows the photo, who asked, any note they left and when.', i: [
      ['Approve', 'Gives the photo to that member. If they were not signed in, they are sent a sign-in link.'],
      ['Reject', 'Refuses the claim. The photo stays in the gallery, unclaimed.'],
      ['Delete photo', 'Removes the photo, its likes, any claim and reports for good. It cannot be undone.']
    ] },
    'decided-wrap': { t: 'Decided claims', p: 'Claims already approved or rejected, with the result on each card.', i: [
      ['Undo', 'Takes the decision back and moves the claim to Pending claims again.'],
      ['Completed', 'Tidies the claim off this list. The photo stays with its current owner.'],
      ['Delete photo', 'Removes the photo, its likes, claim and reports for good.']
    ] },
    'unclaimed-wrap': { t: 'Unclaimed photos', p: 'Gallery photos that have no owner yet.', i: [
      ['Assign', 'Type or pick a member\'s email and press Assign: after a confirm, the photo is given to that member.'],
      ['Has a pending claim request', 'Someone has asked for it: decide it under Pending claims.'],
      ['Delete photo', 'Removes the photo, its likes and reports for good.']
    ] },
    'votes-wrap': { t: 'Build of the Week entries', p: 'This week\'s vote, newest first.', i: [
      ['Remove from voting', 'Takes the photo out of the vote and deletes its votes for this week. The photo stays in the gallery and the reel, the owner cannot put it back in, but they can enter a different photo.'],
      ['Taken out of voting', 'The photos you have already removed.']
    ] },
    'garage-asks-wrap': { t: 'Other makes', p: 'Cars and bikes that are not Teslas are private: only the owner sees them, in their garage, where they can still build a mods list and use the car in Track sessions. They are kept out of the Gallery, the Reel and Build of the Week.', i: [
      ['Make public', 'On a request from the owner: puts the photos in the Gallery and the Reel (Voting stays off until the owner enters a photo). The owner is emailed.'],
      ['Keep private', 'Leaves the car in the garage only. The owner is emailed.'],
      ['Find them', 'Lists non-Tesla cars that anyone can still see: older ones added before the rule, and ones you made public (marked with the date).'],
      ['Remove from public view', 'Makes that car private again. Nothing is deleted and the car stays in its owner\'s garage.']
    ] },
    'ga-find': { t: 'Find them', p: 'Lists every car or bike that is not a Tesla and is still on public view (an Ioniq or a Taycan added before only Teslas went in, or one you made public). Nothing changes until you press Remove from public view on a car.' },
    'ga-email': { t: 'Email the owner', p: 'On: when you press Remove from public view, the owner is emailed to say their car is now private. Off: it happens silently. It starts on.' },

    // ---------------------------------------------------------------- admin.html: reports
    'comments-wrap': { t: 'Reported comments', p: 'Comments members have reported, grouped by the photo they are on.', i: [
      ['Delete', 'Deletes that comment permanently, after a confirm.'],
      ['Leaving it', 'A comment you do nothing about stays up.']
    ] },
    'rphotos-wrap': { t: 'Reported photos', p: 'Photos members have reported.', i: [
      ['Dismiss', 'Clears the reports and keeps the photo live.'],
      ['Delete photo', 'Removes the photo, its likes, claim and reports for good. It cannot be undone.']
    ] },
    'local-wrap': { t: 'Reported in this browser', p: 'Photos this browser has flagged itself, so they show as "Reported" (disabled) on the public site here. It is separate from the server reports above, so clearing one only affects this browser.' },

    // ---------------------------------------------------------------- admin.html: members
    'subscribers-wrap': { t: 'Subscribers', p: 'Everyone with an MT3UK account. Members and subscribers are the same people.', i: [
      ['Send subscribers email now', 'Emails the list of members to modtesla3uk@gmail.com straight away. It also goes out every day at 8pm.'],
      ['Add subscriber', 'Adds a member by first name, last name and email without them signing up.'],
      ['Search and dates', 'Find by name, nickname or email, or by the dates they were added.'],
      ['Edit', 'Changes a member\'s name or email.'],
      ['Send sign-in link', 'Emails them a new one-time sign-in link for My Garage.'],
      ['Delete', 'Deletes the member. Their photos go back to unclaimed.'],
      ['Remove (on a photo)', 'Takes that photo off the member. It goes back to unclaimed.']
    ] },
    'send-digest-btn': { t: 'Send subscribers email now', p: 'Sends the list of members to modtesla3uk@gmail.com right now, after a confirm. The same email goes out every day at 8pm on its own.' },
    'add-subscriber-btn': { t: 'Add subscriber', p: 'Adds a member from the first name, last name and email in the boxes, without them having to sign up. They can sign in with an emailed link.' },
    'subscribers-wrap-nicknames': { t: 'Give nicknames to members without one', p: 'A one-off on the Subscribers panel: every member with a first and last name but no nickname gets first initial and last name, as new members do. Members who cleared their nickname are left alone. Safe to press again: it only gives to those still without one.', i: [] },
    'members-msg-wrap': { t: 'Messages to subscribers', p: 'Write to every member. A message always goes to their Profile inbox and the bell shows it to them as unread.', i: [
      ['Also send it by email', 'Emails it too. Members who have turned emails off are skipped.'],
      ['Send message', 'Sends it to every member, after a confirm.'],
      ['Send a test', 'Emails the title and message to one address with [Test] in the subject. Nothing is saved or sent to anyone else. Choose how it is sent (as members get it, with an unsubscribe header, or plain like a sign-in email) to find what sends it to Junk.'],
      ['Email to everyone not emailed yet', 'On a message already sent: emails the members who have not had it by email.'],
      ['Remove from inboxes', 'Takes the message out of everyone\'s Profile inbox. Emails already sent cannot be unsent.'],
      ['Reported friend messages', 'Members can report a message a friend sent. Remove deletes that message. Block also stops the sender messaging anyone until you unblock them.']
    ] },
    'passkey-nudge-wrap': { t: 'Passkey reminders', p: 'Reminds every member without a passkey to set one up, once each: a bell notification linking to Set up a passkey in their Profile, a push to their devices, and an email if ticked. Count first to see how many it will reach.', i: [
      ['Count members without a passkey', 'Says how many would be reminded, sending nothing.'],
      ['Send the reminder', 'The bell item and push go to each of them, after a confirm. Later presses only reach members who have joined since.'],
      ['Also send it by email', 'Emails it too. Members who have turned emails off are skipped.']
    ] },
    'fbposts-wrap': { t: 'Facebook posts', p: 'Ready-to-paste posts for the MT3UK Facebook group, written from what is on the site now: this week\'s Build of the Week, upcoming events, the latest owner interviews and the fastest lap on Laps. Facebook does not let a site post into a group, so you copy each one and paste it in yourself.', i: [
      ['The post box', 'The words can be changed before you copy. The link at the end carries a Facebook tag, so visitors from the group show in your analytics and see a welcome on the homepage.'],
      ['Copy post', 'Copies exactly what is in the box. Paste it into the group, and Facebook turns the link into a picture card.'],
      ['Refresh', 'Reads the site again, for example after a new event is published or the winner changes.']
    ] },
    'bc-test-btn': { t: 'Send test', p: 'Emails this title and message to the one address typed in, marked [Test], using the way chosen in the drop-down. Nothing is saved or sent to anyone else.' },

    // ---------------------------------------------------------------- admin.html: owner interviews
    'interviews-wrap': { t: 'Owner interviews', p: 'The pipeline of owner interviews: what is published, what is scheduled and where the schedule has gaps.', i: [
      ['Release every', 'How often a new interview should go out. It is used to find the next free slot and to point out gaps.'],
      ['Time to build one', 'How long an interview takes to put together, so the page can say when the next one needs starting.'],
      ['Edit interviews', 'Opens the publish dates for changing. Nothing is saved until you press Review changes.'],
      ['Review changes', 'Shows each change for you to check, then saves it as one update to data/interviews.json. The site updates within a minute or so.'],
      ['Cancel', 'Leaves editing without saving.'],
      ['Search and filters', 'Narrow the list by name, title, car or page, by Standard or Track type, by Scheduled or Published, and sort it. Clear resets them.'],
      ['Drafts', 'Interviews with no publish date yet, kept apart from the schedule.']
    ] },
    'iv-edit-btn': { t: 'Edit interviews', p: 'Opens the publish dates of the interviews so they can be changed. Nothing is saved until you press Review changes and confirm.' },
    'preview-wrap': { t: 'Interview previews', p: 'Until an interview is published, anyone can ask for a one-time code on its page. A code opens that interview for 4 hours, signs them in, and makes them a member if they were not one already. This lists everyone who has opened one.', i: [
      ['Revoke', 'Ends their preview straight away and stops new codes for that email.'],
      ['Restore', 'Undoes a revoke.'],
      ['The form', 'Revoke an email for one interview or for all of them.']
    ] },

    // ---------------------------------------------------------------- admin.html and track-admin.html: sharing
    'shop-orders-wrap': { t: 'Shop orders', p: 'Every paid order from the Shop, newest first, with what to post and where.', i: [
      ['To post and Completed', 'A new order is To post and is counted on the bell. Switch Posted on once it is sent: the buyer is emailed once and the order shows as Completed.'],
      ['Details', 'Opens the full address, what was paid for line by line, postage, total paid, dates and the Stripe session.'],
      ['Archive and Delete', 'Archive tucks an order away (Restore brings it back). Delete removes it for good.'],
      ['Test orders', 'Orders made with a Stripe test key carry a Test pill. Delete all test orders clears them together.'],
    ] },
    'shop-products-wrap': { t: 'Shop products', p: 'Change a product\'s name, price and photos.', i: [
      ['Price', 'One price applies to every size, unless the sizes are priced differently, when each size has its own box.'],
      ['Photos', 'Add a photo, remove one, or make another the main photo (the first one, shown on the card). A product keeps 1 to 8 photos.'],
      ['Save changes', 'Saves that product. The shop shows it within a couple of minutes, and checkout charges the new price.'],
    ] },
    'shop-stock-wrap': { t: 'Shop stock', p: 'Mark a size or a whole product sold out, so it cannot be bought.', i: [
      ['In stock and Sold out', 'Each size has a button. Press it to switch that size, or use Mark all for the whole product.'],
    ] },
    'shop-cards-wrap': { t: 'Offers card and Shop card', p: 'The Offers card and the Shop card on the homepage, and the list of products an offer can pick.', i: [
      ['Shop list', 'Every product an offer can pick. Add products here as they are added to the Shop.'],
      ['Offer', 'Shows the offer on the Offers card while it is switched on and today is between its start and end dates. Each item can show its reduced price from the percentage.'],
      ['Next to the Shop pill', 'An offer line shown beside the Shop pill on the homepage Shop card. Leave it blank to show the pill alone.'],
      ['Shop card highlights', 'One highlight per line, shown as text on the Shop card.'],
    ] },
    'laps-palette': { t: 'Laps dark palette', p: 'The colours the Laps pages use in dark mode, on black. Every Laps page uses this one set.', i: [
      ['Black and white', 'The base is black, the cards are near-black, and the text is white with light grey for secondary text.'],
      ['Accents', 'Gold for the best lap and highlights, orange for your car and alerts, and sky blue, mint and lilac for other cars. Red is for warnings and delete.'],
    ] },
    'theme-wrap': { t: 'Site theme', p: 'The colours of mt3uk.com and laps.mt3uk.com. Each site can be set on its own.', i: [
      ['Navy and orange', 'The navy and orange the sites have used so far.'],
      ['Jade and mist', 'The new theme: pale jade backgrounds, deep jade surfaces and jade buttons. Visitors see it when their next page loads.'],
      ['Green and gold', 'The Jade and mist greens with gold buttons (dark text on the gold). Visitors see it when their next page loads.'],
    ] },
    'editors-wrap': { t: 'Layout editors', p: 'Opens the layout editor on each page. The editor is on when the page address ends with ?layout=edit.', i: [
      ['Open editor', 'Opens that page with its editor on. There is one address for each site: mt3uk.com, laps.mt3uk.com and the test copy.'],
    ] },
    'card-share-wrap': { t: 'Homepage card pictures', p: 'The pictures a shared link to the homepage cards shows (share/card/).', i: [
      ['Rebuild share cards', 'Redraws the pictures now, so a changed offer or Shop card reaches its share link. It takes a few minutes; scrape the link again in Facebook afterwards.'],
    ] },
    'home-share-wrap': { t: 'Homepage sharing', p: 'The picture a shared homepage link shows in WhatsApp, Facebook and the rest.', i: [
      ['Add a picture', 'Pick a photo from the build gallery, upload one, or draw a card from a saved track session. Give each a caption.'],
      ['A different picture each week', 'On: the week\'s picture is taken in turn from the saved ones. Off: the one you pick is always used.'],
      ['Save to the pictures', 'Keeps the new picture in the set.'],
      ['No picture saved', 'The link keeps its usual picture.'],
      ['Timing', 'A change is picked up within a few minutes. A link already sent in a chat keeps its old picture.']
    ] },
    'share-wrap': { t: 'Track sessions sharing', p: 'The picture a shared Track sessions link shows in WhatsApp, Facebook and the rest.', i: [
      ['Add a picture', 'Draw a card from a saved session (its map, times and g chart) or upload a photo. Give it a caption.'],
      ['A different picture each week', 'On: the week\'s picture is taken in turn from the saved ones. Off: the one you pick is always used.'],
      ['Save to the pictures', 'Keeps the new picture in the set.'],
      ['Also used', 'The picture on the Laps front page is the one picked here.'],
      ['Timing', 'Previews update within a few minutes of a change. A link already sent in a chat keeps its old picture.']
    ] },

    // ---------------------------------------------------------------- track-admin.html: access
    'access-wrap': { t: 'Early access', p: 'Track Sessions is an early preview. Members ask for access and wait here.', i: [
      ['Approve', 'Lets that member use Track Sessions, and emails them.'],
      ['Decline', 'Refuses the request.'],
      ['Open to all members', 'Lets every member in without changing any code. Switch it off to go back to the approved list only.'],
      ['Add current testers', 'Press once: it puts members who already had sessions before the preview on the approved list, so they can be revoked like anyone else. After that the list alone decides.'],
      ['Approve by email', 'Add someone to the approved list by typing their email.'],
      ['Approved', 'Everyone allowed in. Revoke takes a member off.'],
      ['Still open to everyone', 'Shared sessions, the leaderboards and the track list.']
    ] },
    'ac-open': { t: 'Open to all members', p: 'On: every member can use Track Sessions, whatever the list says. Off: only the approved members can. It needs no code change, so it is the switch for opening the preview to everyone.' },
    'ac-import': { t: 'Add current testers', p: 'Puts every member who already had sessions before the preview on the approved list. Press it once. After that the approved list alone decides who has access, so they can be revoked like anyone else.' },
    'signin-wrap': { t: 'Sign-in and sign-up', p: 'How signing in and joining works on laps.mt3uk.com. A sign-in is kept per address, so the emailed link always comes back to the address it was asked from.', i: [
      ['Laps has its own sign-in page and emails', 'On (the default): Laps shows its own sign-in page and sends the Laps emails. Off: the Laps sign-in page passes people to the MT3UK one and the MT3UK emails are sent. The link still comes back to laps.mt3uk.com.'],
      ['New Laps sign-ups become MT3UK members too', 'On (the default): joining on Laps makes a full MT3UK member. Off: joining on Laps makes a Laps-only account, which can sign in on Laps but not on mt3uk.com. Joining on mt3uk.com later upgrades it.'],
      ['Email wording', 'The opening line of the Laps sign-in and welcome emails. Blank keeps the built-in words.'],
      ['Save', 'Keeps these settings.'],
      ['New Laps sign-ups', 'Everyone who has joined on Laps, newest first, with their account type. Clear takes one off the list.']
    ] },
    'ls-separate': { t: 'Laps has its own sign-in page and emails', p: 'On (the default): Laps shows its own sign-in page and sends Laps-branded emails. Off: the Laps sign-in page passes visitors on to the MT3UK sign-in and the MT3UK emails are sent. Either way the emailed link comes back to laps.mt3uk.com.' },
    'ls-mt3uk-too': { t: 'New Laps sign-ups become MT3UK members too', p: 'On (the default): joining on Laps makes a full MT3UK member. Off: joining on Laps makes a Laps-only account, which can sign in on Laps but not on mt3uk.com. If that person joins on mt3uk.com later they become a full member.' },
    'tiers-wrap': { t: 'Free tier and Full access', p: 'The free tier limits how many Track sessions a member can upload: each starts with a balance, gets a monthly top-up up to a cap, and loses one for each new session. Members with Full access are not held to it. Nothing shows to members while the switch is Off.', i: [
      ['Off, Testers only, Everyone', 'Off shows members nothing. Testers only applies the free tier to the people on the testers list. Everyone applies it to all members.'],
      ['Allowance', 'Start is the balance a new free member gets. Monthly top-up is added on the 1st of each month. Cap is the most a member can hold.'],
      ['More sessions asked for', 'Members who used up their sessions and asked for more. Add 10 tops the member up and marks the request done. Done marks it done without adding sessions.'],
    ] },
    'feedback-wrap': { t: 'Feedback from members', p: 'What members send from the menu (Give feedback): a message, their nickname, an optional email address and an optional screenshot. Each one is emailed to you and counted on the bell. Clear takes one off the list.', i: [] },
    'kinds-wrap': { t: 'Sprints and hill climbs', p: 'Sprints and hill climbs are hidden from everyone while they are tested. Testers can save, view and see them, including existing sessions. Nothing shows to members while the switch is Off.', i: [
      ['Off, Testers only, Everyone', 'Off hides them from everyone. Testers only shows them to the people on the testers list. Everyone opens them to all members.'],
      ['Add tester', 'Type a member\'s email, or find them by name, to let them use sprints and hill climbs. No email is sent.'],
    ] },
    'nav-places-wrap': { t: 'Navigate addresses', p: 'Addresses that Navigate finds alongside the map\'s own data, for houses the map does not have yet, such as 17 Ryder Way in Flitwick.', i: [
      ['Add an address', 'Saves a house, street or place with its town, postcode and position. Navigate finds it when a member types it in the destination.'],
      ['Remove', 'Takes an address off the list. Navigate stops offering it straight away.'],
    ] },
    'racebox-wrap': { t: 'RaceBox in the Laps app', p: 'The RaceBox test panel on the Profile page of the Laps app. It is still being worked on, so only the members you approve see it in the Laps app, and you.', i: [
      ['Open to all members', 'Shows the panel to everyone using the Laps app. Off leaves it to the approved members.'],
      ['Approved members', 'Members who see the panel in the Laps app. Take away hides it from them again.'],
      ['Find a Laps member', 'Looks up anyone who can sign in to Laps, by nickname, name or email, so you can give access.'],
    ] },
    'tree-wrap': { t: 'Sessions split by kind', p: 'Which members see the Sessions list split by kind under each place: Track day, Sprint, Hill climb, Drag strip and Drives.', i: [
      ['Open to all members', 'On: every member sees the split. Off: only the people on the invited list do.'],
      ['Give access', 'Type a member\'s email to invite them. They see the split the next time they open Sessions.'],
      ['Take away', 'Removes someone from the list. Their Sessions list goes back to the plain view.'],
      ['Find a member', 'Lists everyone who can sign in, with Give access or Take away on each row. Add me adds your own account, so you can test it.']
    ] },
    'offline-wrap': { t: 'Offline mode', p: 'Who is offered Offline mode on the Laps pages, which keeps Laps working with no signal.', i: [
      ['Open to all members', 'On: every member is offered it. Off: only the people on the approved list are.'],
      ['Give access', 'Type a member\'s email to approve them. They are offered Offline mode the next time their page asks.'],
      ['Take away', 'Removes someone from the list. If they had Offline mode on, it is switched off and the copy kept on their device is removed; anything still waiting to be sent stays.'],
      ['Find a Laps member', 'Lists members to search by name or email, with Give access or Take away on each row, and Add me for the account signed in to Laps in this browser.']
    ] },
    'usage-wrap': { t: 'Usage', p: 'How Laps is being used, for deciding whether Laps Pro is worth building.', i: [
      ['Members', 'Members with sessions, how many were active in the last 30 and 90 days, new ones, those who came back (sessions in two or more months) and those with only one session.'],
      ['Sessions', 'Saved in all and in the last 30 and 90 days, how many are shared, how many keep their readings and the storage they take, split by type.'],
      ['Each week', 'Sessions saved a week for 12 weeks, with how many vehicles.'],
      ['Vehicles and boards', 'Vehicles by make, boards with entries, and the access list.'],
      ['Count again', 'Reads everything again. It can take a moment on a big list.'],
      ['Dates', 'They are when a session was saved, not when it was driven.']
    ] },
    'us-load': { t: 'Count again', p: 'Reads every member\'s session list again and recounts. It only reads, changes nothing, and can take a moment.' },

    // ---------------------------------------------------------------- track-admin.html: members' sessions
    'new-sessions-wrap': { t: 'New sessions', p: 'Every session a member saves is listed here, counted on the bell and emailed to MT3UK with the member, car, track, result and a link.', i: [
      ['Clear', 'Takes that session off the list once you have seen it.'],
      ['Clear all', 'Empties the list.'],
      ['The switch at the top', 'New sessions turns all of this off: nothing is listed, counted or emailed. The Email switch still covers the email.']
    ] },
    'ns-clear-all': { t: 'Clear all', p: 'Takes every session off the New sessions list and the bell. The sessions themselves are not touched.' },
    'lines-wrap': { t: 'Line editing', p: 'A member cannot move the start and finish lines on a session they have saved. They press Request Edit Map on it and wait here.', i: [
      ['Allow', 'Lets them edit that one map, and emails them.'],
      ['Sent for approval', 'When they send a change you are emailed the lines and time as they were and would be, with the old and new lines pictured on the map. Nothing changes until you decide.'],
      ['Accept', 'Works the time out again from the saved readings and shows you the result first. On a listed course it makes the new lines the course\'s official lines and re-times every other session at that track (a time that moves by over 10% is held back), so it can change other members\' times.'],
      ['Undo', 'Throws the change away. The session stays as it was.'],
      ['Revoke', 'Switches that member\'s editing off once they are done.'],
      ['Rename the track', 'The same steps for renaming a track on a session at a track we do not list. Accept changes the name on that session only.']
    ] },
    'member-sessions-wrap': { t: 'Member sessions', p: 'Look at a member\'s sessions, even private ones, to help them.', i: [
      ['Find sessions', 'Search by email. You get a read-only view without their notes.'],
      ['Logged', 'Each view is logged under Recent admin views, and members are told in the privacy page.'],
      ['Rename', 'A session at a track we do not list can be renamed here. One at a listed track takes its name from the Tracks panel.']
    ] },
    'ms-find': { t: 'Find sessions', p: 'Lists the sessions of the member with the email typed in, including private ones, in a read-only view without their notes. Each look is logged under Recent admin views.' },

    // ---------------------------------------------------------------- track-admin.html: tracks
    'tracks-wrap': { t: 'Tracks', p: 'The tracks, courses and drag strips Track Sessions recognises from a member\'s file.', i: [
      ['New track requests', 'A member saved a session at a place or layout we could not place. Open map checks its lines first. Approve and add track makes the layout or course from the request and links that member\'s sessions. Set up by hand opens the form instead. Dismiss closes it.'],
      ['Added by a member, to review', 'A member added the track or layout themselves with Add this track now. It is live already. Mark reviewed clears the flag, Edit the track opens it for changes.'],
      ['Map: (layout name)', 'Opens the satellite map to see or move that layout\'s start (and finish) line.'],
      ['Edit', 'Changes the track\'s name, position, type and its layouts: length, start and finish lines (Set the start line on the map), organiser, sectors and corners.'],
      ['Check sessions here', 'Lists every session at that track with the time it has and the time it would get, and saves nothing.'],
      ['Re-time sessions here', 'Works every session at that track out again from its saved readings on the track\'s lines as they are now, then rebuilds the leaderboards. Use it after correcting a track\'s lines. A time that moves by over 10% is held back unless the switch is on.'],
      ['Remove', 'Takes the track off the list. Sessions already saved keep their name.'],
      ['Add hill climb, sprint, drag strip', 'Adds a second entry for the same place as another kind.'],
      ['Official lines', 'A layout with an official start line times every session on it the same way, so results can be compared. A layout with no line is timed from each member\'s own line until you set one.']
    ] },
    'tk-list-wrap': { t: 'Tracks list', p: 'Every track, in alphabetical order. Filter by track name or by type (Circuit, Sprint, Hill climb, Drag strip). Each layout has buttons to open its map, edit it, check or re-time its sessions, or remove it.' },

    // ---------------------------------------------------------------- track-admin.html: leaderboards
    'board-checks-wrap': { t: 'Problems and checks', p: 'Find out why a session is not on a leaderboard, one at a time or all at once.', i: [
      ['Check', 'Paste a session link or id. It says which board the session belongs on (Track days, Sprint, Hill climb or Drag), whether its car is on it, and what is stopping it if not.'],
      ['Find problems', 'Looks through the shared sessions and lists every one that is not on a board for a fixable reason, and any board that has entries but no count.'],
      ['Repair', 'Writes the session, its car\'s shared list and the board again from the session\'s own record. If the track or layout has gone from the list, it finds the listed one it looks like and links the session to it.'],
      ['Never changes times', 'It only fixes where a session is listed. Use Re-time to change times.']
    ] },
    'ms-check': { t: 'Check', p: 'Paste a session link or id: it says which board that session belongs on, whether its car is on that board, and, if not, what is stopping it (sharing set to Only me, no track or layout matched, a request still waiting, taken off by you, or another session being the car\'s fastest).' },
    'ms-problems': { t: 'Find problems', p: 'Looks through the first 700 members\' session lists and shows every shared session that is not on a board for a fixable reason, with the reason, plus any board that has entries but no count in the track list. Each one has a Repair button. It only reads until you press Repair.' },
    'boards-wrap': { t: 'Rebuild and re-time', p: 'Tools to bring leaderboards and saved sessions up to date after something changes.', i: [
      ['Rebuild all leaderboards', 'Goes through every car, a few at a time, and rewrites its entry on each board it is on: its best for every mix of conditions and tyres, its track-relevant mods, make and model, driven wheels, and the board\'s count and top three. It changes no session or time and is safe to run any time.'],
      ['Check sessions', 'A dry run. Lists the sessions timed with an older version of the timing code that still have their saved readings, with the time they have and the time they would get. Saves nothing.'],
      ['Re-time out of date sessions', 'The same, but it saves, after a confirm. Each session is read again from its saved readings with the member\'s own settings, its laps, times and figures are replaced, and the leaderboards are rebuilt. Sessions already on the current version, mapped drives and sessions with no readings kept are skipped.'],
      ['Also re-time big changes', 'A safety catch. Off: a session whose best time would move by more than 10% is held back and listed (that usually means the wrong lines or laps). On: those are saved too.']
    ] },
    'tk-owner-emails': { t: 'Fill in owners for likes', p: 'Gives each session saved before likes its owner\'s email, so a like can reach the owner by bell, push and email. Members are read a few at a time. Sessions that already have an owner are left alone, so running it again changes nothing.' },
    'tk-rebuild': { t: 'Rebuild all leaderboards', p: 'Goes through every car, a few at a time, and rewrites its entry on each leaderboard it is on: its best for every mix of conditions and tyres, its track-relevant mods, make and model, driven wheels, and the board\'s count and top three. It changes no session or time, and is safe to run any time.' },
    'tk-retime-check': { t: 'Check sessions', p: 'A dry run: lists the sessions timed with an older version of the timing code that still have their saved readings, with the time each has now and the time it would get. It saves nothing. A time that would move by over 10% is flagged.' },
    'tk-retime': { t: 'Re-time out of date sessions', p: 'Reads each out-of-date session\'s saved readings again with the member\'s own settings and replaces its laps, times and figures, then rebuilds the leaderboards. It asks first. It skips sessions already on the current version, mapped drives, and sessions with no readings kept (the member uses Add the readings again).' },
    'tk-retime-big': { t: 'Also re-time big changes', p: 'A safety catch for Re-time. Off (the default): a session whose best time would move by more than 10% is held back and listed as not saved, because that usually means the wrong lines or laps were picked. On: those are saved too.' },
    'drive-wrap': { t: 'Driven wheels', p: 'Every vehicle that has sessions, and the wheels it drives (FWD, RWD or AWD) as worked out from its make, model and version, or as its owner set.', i: [
      ['Load vehicles', 'Lists them. Vehicles we cannot tell come first.'],
      ['Set or correct', 'Saved to the vehicle, stamped on all its sessions and put on its leaderboard rows.'],
      ['A whole model', 'A default for every vehicle of a model is set on the Vehicles panel.']
    ] },
    'dw-load': { t: 'Load vehicles', p: 'Lists every vehicle that has sessions with its driven wheels, the ones we cannot tell first. Setting one saves it to the vehicle, stamps all its sessions and refreshes its leaderboard rows.' },

    // ---------------------------------------------------------------- track-admin.html: content
    'copy-wrap': { t: 'Welcome text', p: 'What a visitor who is not signed in sees at the top of Track Sessions, and the upload tip.', i: [
      ['Heading, paragraph and tick list', 'Anything left blank keeps the built-in words.'],
      ['Show the tip', 'On: the light bulb in the heading of Sessions and the Leaderboard opens the upload tip.'],
      ['Tip heading and text', 'Blank keeps the built-in words.'],
      ['Save', 'Keeps your wording.'],
      ['Use the built-in words', 'Clears your wording so the built-in text is used.']
    ] },
    'tc-tip-on': { t: 'Show the tip', p: 'On: the light bulb by Add a session, in the heading of Sessions and the Leaderboard, opens the upload tip. Off: the tip is not shown (on Sessions the bulb stays for Fastest right now).' },
    'news-wrap': { t: 'Announcement', p: 'One line at the top of every member\'s Sessions, until they close it.', i: [
      ['Show it on Sessions', 'On: members see it. Off: it is kept but not shown.'],
      ['Link', 'Optional: a page of the site, such as leaderboards.html, or an https:// address.'],
      ['Save', 'New words or a new link show again to members who closed the last one.'],
      ['Remove', 'Takes it away.']
    ] },
    'logo-wrap': { t: 'Laps logo', p: 'The mark beside Laps in the header and footer, the browser tab icon, the iPhone home-screen icon and the sharing card.', i: [
      ['Pick a mark', 'Lap timer, Loop, Ramp or Chevron, each shown on light, on dark and as an app icon.'],
      ['Use this logo', 'Saves the choice. Pages pick it up on their next load (within a minute or two). Lap timer is the default.'],
      ['Installed Android app', 'Its icon comes from a fixed file and only follows a new choice after the app manifest is changed in a commit.']
    ] },
    'panels-wrap': { t: 'Laps panels', p: 'The sections of the Laps front page, and where each one shows.', i: [
      ['Front page, Sessions, Leaderboard', 'Where the section shows. Sessions and the Leaderboard show it under the list, to signed-in members only.'],
      ['Heading, intro line, cards and chips', 'Your words in place of the front page\'s own. Anything left blank keeps them.'],
      ['Save', 'Keeps your changes. The pages show them on their next load, within two minutes.'],
      ['Use the front page\'s own words', 'Clears every change, and every section goes back to the front page only.']
    ] },
    'all-sessions-wrap': { t: 'All sessions', p: 'Every Track session from every member, read only, to look things up.', i: [
      ['Member, track, logger, type', 'Narrow the list. The member box matches the start of a first name, last name, nickname or email.'],
      ['Find and Load more', 'Find starts again from the top. Load more adds the next page of members.'],
      ['Private sessions and notes', 'Private sessions are listed and marked. Members\' notes are never shown.']
    ] },
    'session-sound-wrap': { t: 'Session playback sound', p: 'The motor sound that plays with a session\'s laps. It rises and falls with the car\'s speed, and is separate from the Sound panel.', i: [
      ['Settings', 'Changing these does not change the Sound panel, and the other way round.'],
      ['Save', 'Puts the settings on the worker, so every session plays the same sound.']
    ] },
    'sound-wrap': { t: 'Sound', p: 'The electric motor sound: how it pulls, holds and lifts, with a preview to listen to it.', i: [
      ['Sliders and Play', 'Move them and press Play to hear the sound as it will be heard.'],
      ['Save', 'Puts the settings on the worker, so the sound used on the site follows them.'],
      ['Download', 'Gives a WAV file you can turn into an MP3 with any converter.']
    ] },
    'explainer-wrap': { t: 'Laps video', p: 'The animation at the top of the Laps front page: its circuit, speed, sound, words and the sign-in line.', i: [
      ['Circuit, mph or km/h, speed', 'The made-up circuit shown, the units for the speeds in it, and how fast the picture runs (Slow is the default).'],
      ['Sound', 'The sound played under it. The built-in sounds are made in the browser; Your own file uses an MP3 or OGG you upload below, up to 5 MB.'],
      ['Loop and Early preview label', 'Loop replays the animation; off, it plays once and stops on the end card. The label switch shows or hides Early preview on that card.'],
      ['Words', 'The title and caption of each scene. Anything left blank keeps the built-in words.'],
      ['Save and preview', 'Save puts the changes on laps.mt3uk.com within two minutes. The preview here shows them straight away.'],
      ['Use the built-in words and settings', 'Clears every change and removes an uploaded file.']
    ] },
    'tyres-wrap': { t: 'Tyres', p: 'The tyre makes, their models and the Width, Profile and Diameter choices offered in Track sessions.', i: [
      ['Starting list', 'data/tyres.json. Changes made here are stored on top of it and are live straight away.'],
      ['Model box', 'It suggests a make\'s models, but members can still type anything.'],
      ['Taking a make off', 'A make can be taken off the list.'],
      ['Sizes', 'A size list is only stored when it differs from the file\'s.']
    ] },
    'pads-wrap': { t: 'Brake pads', p: 'The brake pad makes and compounds members pick on the Add page, with what each maker publishes about a compound.', i: [
      ['Starting list', 'data/pads.json. Changes made here are stored on top of it and are live straight away.'],
      ['Maker data', 'Use, friction level (\u03bc) and working temperature range. Leave a figure blank rather than guess it: members see it marked as the maker\'s figures, beside what Laps has measured.'],
      ['Original equipment', 'The car\'s own pads, for a member who has not changed them.'],
      ['Removing', 'Taking a make off the list does not change sessions that already use it.'],
      ['Use the built-in list', 'Drops your changes to a make that is in the file.']
    ] },
    'vehicles-wrap': { t: 'Vehicles', p: 'The makes and models offered when a car or bike is added, with their variants and driven wheels.', i: [
      ['Make type', 'A make is a car or a bike, and the same name can be both.'],
      ['Edit', 'Renames a make and lists its models. For each model: its variants (the Version choices in My Garage) and each one\'s own driven wheels, plus Remove model and Add a model.'],
      ['Required', 'The member must pick a version. Off, it is optional.'],
      ['Free text', 'Adds a Type it in choice so a member can type any version.'],
      ['Shown', 'A hidden make keeps its models but is left out of every list members pick from. Tesla is always offered.'],
      ['Remove and Restore', 'Removes a make from the file\'s list (Restore brings it back with its models and variants). A make you added is deleted for good.'],
      ['Default (driven wheels)', 'What a model\'s vehicles take unless the version says otherwise or the owner set it. Setting one updates the sessions of every vehicle of that model and its leaderboard rows.'],
      ['Use the built-in list', 'Drops your changes to a make.']
    ] },
    'cars-wrap': { t: 'Members\' cars', p: 'Every car and bike in members\' garages with its settings: type, make, model, version, year and driven wheels.', i: [
      ['Edit a row', 'Each drop-down offers the vehicle list\'s choices, with Type it in for anything else. Save writes them to the car, updates its sessions and refreshes its leaderboard rows, as if the owner had saved them.'],
      ['Cars with no model', 'They come first.'],
      ['Stale', 'A record with no owner, no live photo and no sessions is marked stale. Remove (or Remove all stale) deletes it. Nothing else is deleted.'],
      ['Find', 'Filters by owner or car.']
    ] },
    'mc-load': { t: 'Load cars', p: 'Lists every car and bike in the garages with its settings so you can check and change them. Nothing changes until you press Save on a row.' }
  };

  var SVG = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8"/><path d="M12 17h.01"/></svg>';
  var pop = null, openFor = null;

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.className = 'help-pop';
    pop.setAttribute('role', 'dialog');
    pop.hidden = true;
    document.body.appendChild(pop);
    return pop;
  }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function close(refocus) {
    if (!pop || pop.hidden) return;
    pop.hidden = true;
    if (openFor) { openFor.setAttribute('aria-expanded', 'false'); if (refocus) openFor.focus(); }
    openFor = null;
  }
  function place(btn) {
    var r = btn.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = window.innerHeight;
    pop.style.maxWidth = Math.min(380, vw - 16) + 'px';
    pop.style.left = '0px'; pop.style.top = '0px';
    var w = pop.offsetWidth, h = pop.offsetHeight;
    var left = Math.max(8, Math.min(r.left + r.width / 2 - w / 2, vw - w - 8));
    var below = r.bottom + 8, top = below + h <= vh - 8 ? below : Math.max(8, r.top - h - 8);
    pop.style.left = left + 'px';
    pop.style.top = top + 'px';
  }
  function show(btn, id) {
    var entry = HELP[id];
    if (!entry) return;
    if (openFor === btn) { close(true); return; }
    close(false);
    var p = ensurePop();
    p.textContent = '';
    p.setAttribute('aria-label', 'Help: ' + entry.t);
    var x = el('button', 'help-close');
    x.type = 'button'; x.setAttribute('aria-label', 'Close help'); x.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
    x.addEventListener('click', function () { close(true); });
    p.appendChild(x);
    p.appendChild(el('h4', 'help-title', entry.t));
    if (entry.p) p.appendChild(el('p', 'help-lead', entry.p));
    if (entry.i && entry.i.length) {
      var dl = el('dl', 'help-list');
      entry.i.forEach(function (row) { dl.appendChild(el('dt', '', row[0])); dl.appendChild(el('dd', '', row[1])); });
      p.appendChild(dl);
    }
    p.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    openFor = btn;
    place(btn);
  }

  function make(id, entry) {
    var b = el('button', 'help-btn');
    b.type = 'button';
    b.setAttribute('data-help-for', id);
    // A name that does not repeat the control's own, so a search for a button by its name never lands on a help button.
    b.setAttribute('aria-label', 'What does this do?');
    b.setAttribute('aria-expanded', 'false');
    b.title = 'What does this do?';
    b.innerHTML = SVG;
    b.addEventListener('click', function (e) {
      // Inside a panel title: a click must not open or close the panel.
      e.preventDefault(); e.stopPropagation();
      show(b, id);
    });
    // In a panel title, Enter and Space on the button must not toggle the panel either.
    b.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
    return b;
  }

  function addButtons() {
    Object.keys(HELP).forEach(function (id) {
      var target = document.getElementById(id);
      if (!target || target.getAttribute('data-help-added')) return;
      var entry = HELP[id], btn = make(id, entry);
      if (target.tagName === 'DETAILS') {
        // At the right-hand end of the panel's title bar, clear of the title and its count.
        var bar = target.querySelector('summary');
        if (!bar || !bar.querySelector('.panel-title')) return;
        bar.classList.add('has-help');
        bar.appendChild(btn);
      } else {
        target.insertAdjacentElement('afterend', btn);
      }
      target.setAttribute('data-help-added', '1');
    });
  }

  document.addEventListener('click', function (e) {
    if (!pop || pop.hidden) return;
    if (e.target.closest('.help-pop') || e.target.closest('.help-btn')) return;
    close(false);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(true); });
  window.addEventListener('resize', function () { close(false); });
  window.addEventListener('scroll', function () { if (openFor) place(openFor); }, true);

  // Panels and controls the pages draw later get theirs too.
  var timer = null;
  function later() { clearTimeout(timer); timer = setTimeout(addButtons, 120); }
  function start() {
    addButtons();
    if (window.MutationObserver) new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  window.MT3UKAdminHelp = { help: HELP, refresh: addButtons };
})();
