# SOP 01: Guest Check-In and Property Access

**Company:** Harbor & Pine Stays (fictional, for the hiring test only)
**Owner of this SOP:** Guest Experience Lead
**Applies to:** All Virtual Assistants (VAs) handling guest messages
**Last reviewed:** 2026-10-12

---

## 1. Purpose

Make sure every guest can get into the property on time, without stress, and without us ever sharing access details too early or with the wrong person.

## 2. Properties covered

| Property | Address (fictional) | Entry type | Standard check-in |
|---|---|---|---|
| The Harbor Loft | 112 River Street, Unit 4B | Smart lock (keypad) | 4:00 PM |
| Oak Street Cottage | 58 Oak Street | Smart lock + lockbox backup | 4:00 PM |
| Bellview Tower 1207 | 300 Bellview Ave, Unit 1207 | Building fob + unit keypad | 3:00 PM |
| Riverside Duplex A | 9 Riverside Lane, Unit A | Smart lock | 4:00 PM |
| Riverside Duplex B | 9 Riverside Lane, Unit B | Smart lock | 4:00 PM |

Standard check-out for all properties is **11:00 AM**.

## 3. Timeline before arrival

| When | What the VA does |
|---|---|
| Booking confirmed | Send the Welcome message (template W1). Do **not** include any codes. |
| 3 days before arrival | Confirm the guest's estimated arrival time and number of guests. Ask for the license plate if they are bringing a car (see SOP 03 Parking). |
| 1 day before arrival, 10:00 AM | Generate the guest door code in the lock app (see section 4) and check it is scheduled for the right dates. |
| Arrival day, 12:00 PM | Send the Arrival message (template A1) with the door code, Wi-Fi name and parking details. |
| Arrival day, 30 min after check-in time | If the lock app shows no entry, send the "Did you make it in?" message (template A2). |
| Arrival day, 9:00 PM | If there is still no entry and no reply, add a note to the Daily Tracker for the morning shift. |

**Never send door codes earlier than 12:00 PM on the arrival day**, even if the guest asks. If a guest asks early, reply with template A3.

## 4. Creating door codes

1. Open the lock app and find the property.
2. Create a new guest code:
   - Code = the **last 4 digits of the guest's phone number**.
   - If the last 4 digits are a simple pattern (1111, 1234, 0000) or match another active code, use the last 4 digits + 1 on the final digit (for example 1234 becomes 1235).
   - Start time: check-in time on the arrival day.
   - End time: 11:30 AM on the departure day (a 30-minute grace period after check-out).
3. Name the code: `GuestLastName_ArrivalDate` (for example `Rivera_2026-11-03`).
4. Save, then reopen the code and confirm the dates are correct.
5. Record "Code created" in the Daily Tracker with your initials.

### Bellview Tower 1207 extra step
The building needs a **building fob**. The fob is in lockbox #2 at the side entrance (lockbox code is in the internal Access Sheet, never in guest messages until arrival day). The guest returns the fob to the same lockbox at check-out. A lost fob costs **$75**, charged from the damage deposit (see SOP 05).

### Oak Street Cottage backup
If the smart lock battery dies or the keypad fails, the guest uses the **backup lockbox** on the porch railing. Only give the backup lockbox code after you have confirmed the keypad is not working (guest sends a photo or the lock app shows "offline").

## 5. Message templates

**W1 – Welcome (on booking)**
> Hi {first name}, thank you for booking {property name}! We're looking forward to hosting you. Check-in is from {check-in time} and check-out is by 11:00 AM. We'll send your door code and arrival details on the day you arrive, around noon. If you have any questions before then, just message us here.

**A1 – Arrival details (arrival day, 12:00 PM)**
> Hi {first name}, your stay at {property name} starts today! Your door code is **{code}** and it works from {check-in time}. Wi-Fi: {network} / password in the welcome book on the kitchen counter. Parking: {parking summary from SOP 03}. If anything doesn't work, message us here any time – we reply within 15 minutes between 8 AM and 10 PM.

**A2 – Did you make it in?**
> Hi {first name}, just checking you made it in OK? Let us know if you need anything.

**A3 – Guest asks for the code early**
> Great question! For security, door codes are sent on the day of arrival around noon. You'll have everything you need well before check-in time.

## 6. Problems at the door

| Problem | What to do | Time limit |
|---|---|---|
| Code doesn't work | 1) Ask the guest to press the lock logo then enter the code then press the lock logo again. 2) Check the code's start time in the app. 3) If still failing, send a one-time remote unlock from the app. | Reply within 5 minutes |
| Lock shows offline | Use the remote unlock if possible. For Oak Street Cottage give the backup lockbox code. Otherwise call the on-call manager. | 10 minutes |
| Guest arrives before check-in time | Follow SOP 02 (Early Check-In). Do not unlock early without approval. | — |
| Guest locked out at night (after 10 PM) | Follow SOP 10 section 5 (after-hours emergencies). | Immediately |
| Wrong person messages asking for code | Do not send the code. Only the booking guest, from the booking platform thread, receives codes. | — |

## 7. Identity and security rules

- Codes are only sent through the **booking platform message thread**, never by text, WhatsApp or email unless the Guest Experience Lead approves.
- If the guest asks to change the code to something they choose, politely say no – codes are generated by our system.
- If a guest says they are "the guest's friend/relative" and asks for access, do not share anything. Ask the booking guest to confirm in the platform thread, then add the extra person's name to the reservation notes.
- Never post codes in team chat. Refer to them as "code created" only.

## 8. Escalation contacts

| Situation | Contact |
|---|---|
| Lock hardware failure | Maintenance Coordinator (see SOP 10) |
| Guest cannot get in for more than 20 minutes | On-call manager (phone in internal contact sheet) |
| Security concern (suspicious person, forced entry) | On-call manager, then local non-emergency police line |

## 9. Logging

Every access issue goes in the Daily Tracker: property, guest name, what happened, what you did, time resolved, your initials.
