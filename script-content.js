// Luke's call script + objection comebacks, shown in the "Script" modal.
// Kept in sync with luke-bot.js so callers see the same pitch as the Telegram bot.
window.SALES_SCRIPT_HTML = `
  <h3>📞 The Call Script</h3>

  <h4>1. Opener</h4>
  <p>"Hi, is this [business]? Awesome — my name's [you], I'm calling on behalf of Will, a website
  builder here in Christchurch. Have I caught you at an ok time for a quick sec?"</p>

  <h4>2. The hook</h4>
  <p>"I'll be quick. I noticed [business] doesn't have a website yet, and we help NZ businesses get a
  simple professional site so customers can find them on Google. The cool part is Will builds you a
  free sample first, and you only pay if you're happy with it."</p>

  <h4>3. The offer</h4>
  <p>"It's a one-off $299, no monthly fees, and you own the site completely. No catch."</p>

  <h4>4. The close</h4>
  <p>"Would it be alright if Will put together a free sample for [business]? Costs you nothing to look
  at it. I'd just grab the best email to send it to."</p>

  <p class="script-note">When they say yes → get their <b>email</b> (and any colours/style they like),
  tell them Will sends the free sample soon, then mark the lead <b>Interested</b> with their email.</p>

  <hr>
  <h3>🛡️ Objection Comebacks</h3>

  <h4>"Too busy / not interested"</h4>
  <p>"No worries at all. The sample's free with zero obligation — can I just flick it to your email and
  you look whenever suits? If you don't like it, ignore it."</p>

  <h4>"I already use Facebook"</h4>
  <p>"Heaps of businesses do — a website just means you show up on Google when people search, and it's
  yours, not rented from Facebook. The sample's free so you can compare."</p>

  <h4>"How much again?"</h4>
  <p>"$299 one-off, that's it. No monthly fees, you own it, and you only pay once you're happy with the
  free sample."</p>

  <h4>"I don't have time to deal with it"</h4>
  <p>"That's the best part — Will does all the work off your business info. You just take a look. Two
  minutes of your time."</p>

  <h4>"Is this a scam / who are you?"</h4>
  <p>"Fair question. Will's a local website builder in Christchurch, the sample is genuinely free, and we
  never ask for payment or card details over the phone. You only pay if you love the site."</p>

  <h4>"Just send me info"</h4>
  <p>"Will do — what's the best email? Will sends an actual free sample site, not just a brochure, so you
  can see exactly what you'd get."</p>

  <h4>Not the owner</h4>
  <p>"No worries — who's the best person to talk to about the website, and when's a good time to catch
  them?"</p>
`;
