'use strict'

// These are the only literal bodies that a learned rule may release. Neither
// an agent-supplied template nor a similarity score grants delivery authority.
module.exports = {
  availability: ['Ok, no worries.\nTake care~', '好，沒問題，保重～'],
  received: ['Received, thanks!', '收到，謝謝！'],
  thanks: ["You're welcome!", '不客氣！']
}
