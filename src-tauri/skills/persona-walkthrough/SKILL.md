---
name: persona-walkthrough
description: Walk through a landing page, store or sign-up page as one real buyer would - scroll by scroll, their thoughts out loud - then list the fixes that would make them act. Use for "will this page sell?" or "review my page".
---

# Persona walkthrough

Read a page the way one real visitor reads it: fast, on a phone, a little
suspicious, deciding in seconds. Their reactions show what a checklist misses.
This is a simulation, not research with real people: say so in the report, and
call the findings strong guesses to test, not facts.

## 1. Build the persona first

Agree on one person before looking at the page. Ask the user what they know;
fill the rest from who the page is for and say it is your guess.

```
Name and age:      Ana, 34
Where and how:     Cebu, on a mid-range Android phone, mobile data
Why she is here:   needs a birthday cake for Saturday
How she arrived:   Facebook ad / Google search "custom cake cebu" / a friend's link
What she saw before: two other bakeries' pages
Fears:             paying first and getting nothing; hidden delivery fee
Must know to act:  price, delivery area, how to order, how to pay
```

A thin persona gives thin findings. For a Philippine audience, think about
what earns trust here: real photos, prices in pesos, reviews or tagged posts,
COD or GCash/Maya, a Messenger link, a physical address, a DTI or business
name, delivery areas spelled out.

## 2. Look at the real page

Render it, do not judge from code. Use `take_screenshot` at phone width
(375 wide, tall enough for the whole page) and at 1280 for desktop; see
`visual-qa`. Read the actual words on the page too. Work from the phone view:
that is where most visitors are.

## 3. The five-second test

From the top of the page only, can the persona answer:
- What is this?
- Is it for me?
- What do I do next?

Any "no" is the first finding, whatever else is good.

## 4. Scroll by scroll

For each screen-height of the page, write two parts, kept apart:

**Her thoughts** - in her own words, not marketing words. "Ang ganda, pero
magkano?" not "the value proposition lacks pricing clarity". Taglish is fine
when that is how she thinks.

**Notes** - the same screen checked against:
- Clarity: is it obvious what is offered and what it costs?
- Relevance: does it match why she came (the ad, the search words)?
- Trust and worry: what makes her feel safe, what makes her hesitate?
- Distraction: what pulls her away from acting?
- Urgency: is there a real reason to act now? Fake timers count against.
- The button: can she order or message from here without scrolling?

Keep her consistent. A worried buyer does not relax unless something on the
page earns it; name what did.

## 5. The verdict

```
Would Ana act?   Yes / Not yet / No - and the moment she decided
Where she left:  the screen and the reason
Top fixes:       1. ... (quick, big effect)
                 2. ...
                 3. ...
Bigger changes:  only if worth the work
```

Tie every fix to a screen and to her reaction ("Screen 2: she looked for the
price and gave up - put the price under the photo"). Three strong fixes beat
ten weak ones. When the user wants, run a second persona; where two personas
want opposite things, say which one the page should serve.

Offer to make the fixes. When you make them, look again at phone width.
