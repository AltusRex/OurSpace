/**
 * Ready-made boxes for the editor's "Add a box" panel: small boxes that come with their own
 * script, to use as they are or to learn from. Each script uses `self` for its own box, and
 * box("...") only for boxes inside it, so any number of copies can sit on one profile.
 */
import type { ContainerInstance } from "../model.js";

export interface ReadyBox {
  label: string;
  description: string;
  box: ContainerInstance;
}

const plain = { background: "transparent", "border-color": "transparent", "box-shadow": "none" };

export const READY_BOXES: Record<string, ReadyBox> = {
  counter: {
    label: "Click counter",
    description: "Counts how many times visitors click it (until they leave the page).",
    box: {
      id: "counter",
      type: "box",
      title: "Click me!",
      props: { html: "<p>Nobody has clicked me yet.</p>" },
      style: { "text-align": "center", "font-size": "16px", cursor: "pointer" },
      placement: { x: 0, y: 0, w: 240, h: 110 },
      script: `-- Click counter: counts clicks on this box.
local clicks = 0

self:on("click", function()
  clicks = clicks + 1
  self:set_text("Clicked " .. clicks .. (clicks == 1 and " time" or " times") .. "!")
  sound.play("pop", { pitch = clicks % 12 })
  self:scale(1.08, 0.08)
  after(0.08, function() self:scale(1, 0.15) end)
end)
`,
    },
  },

  "sound-board": {
    label: "Sound board",
    description: "Click for a random sound effect. Shows how sound.play and sound.note work.",
    box: {
      id: "sound-board",
      type: "box",
      title: "Sound board",
      props: { html: "<p>Click me for a sound!</p>" },
      style: { "text-align": "center", "font-size": "15px", cursor: "pointer" },
      placement: { x: 0, y: 0, w: 260, h: 120 },
      script: `-- Sound board: every click plays a different sound.
-- sound.play(name, { volume = 0.5, pitch = 3 }) plays a built-in sound.
-- sound.note("C5", 0.3) plays one note. Visitors can mute the profile.
local names = sound.names()
local tune = { "C5", "E5", "G5", "C6" }
local n = 0

self:on("click", function()
  n = n + 1
  if n % 5 == 0 then
    for i, note in ipairs(tune) do
      after(i * 0.15, function() sound.note(note, 0.2, { wave = "triangle" }) end)
    end
    self:set_text("Ta-da!")
  else
    local name = names[random(1, #names)]
    sound.play(name)
    self:set_text('That was "' .. name .. '". Click again!')
  end
end)
`,
    },
  },

  "magic-8-ball": {
    label: "Magic 8-ball",
    description: "Ask a question, click, and it shakes and gives an answer.",
    box: {
      id: "magic-8-ball",
      type: "box",
      title: "Magic 8-ball",
      props: { html: "<p>Think of a yes-or-no question, then click me.</p>" },
      style: { "text-align": "center", "font-size": "15px", cursor: "pointer" },
      placement: { x: 0, y: 0, w: 260, h: 130 },
      script: `-- Magic 8-ball: click for an answer. Add your own answers to the list.
local answers = {
  "It is certain.", "Without a doubt.", "Ask again later.", "Don't count on it.",
  "Signs point to yes.", "Very doubtful.", "Better not tell you now.", "Outlook good.",
}
local busy = false

self:on("click", function()
  if busy then return end
  busy = true
  self:set_text("...")
  -- A little shake: left, right, left, back to where it was.
  self:move_by(-6, 0, { time = 0.06 })
  after(0.06, function() self:move_by(12, 0, { time = 0.06 }) end)
  after(0.12, function() self:move_by(-12, 0, { time = 0.06 }) end)
  after(0.18, function() self:move_by(6, 0, { time = 0.06 }) end)
  after(0.5, function()
    self:set_text(answers[random(#answers)])
    busy = false
  end)
end)
`,
    },
  },

  dice: {
    label: "Dice roller",
    description: "Click to roll two dice.",
    box: {
      id: "dice",
      type: "box",
      title: "Roll the dice",
      props: { html: "<p>⚀ ⚀</p>" },
      style: { "text-align": "center", "font-size": "40px", cursor: "pointer" },
      placement: { x: 0, y: 0, w: 220, h: 120 },
      script: `-- Dice roller: click to roll two dice.
local faces = { "⚀", "⚁", "⚂", "⚃", "⚄", "⚅" }
local turn = 0

self:on("click", function()
  turn = turn + 360
  self:spin(turn, 0.4)
  local a, b = random(6), random(6)
  after(0.4, function() self:set_text(faces[a] .. " " .. faces[b] .. "  = " .. (a + b)) end)
end)
`,
    },
  },

  "bouncing-logo": {
    label: "Bouncing logo",
    description: "A word that bounces around inside its box, like an old screensaver.",
    box: {
      id: "bouncer",
      type: "group",
      title: "Screensaver",
      props: { direction: "column", gap: 0 },
      style: { "min-height": "220px" },
      placement: { x: 0, y: 0, w: 360, h: 240 },
      children: [
        {
          id: "logo",
          type: "box",
          props: { html: "OurSpace" },
          style: { ...plain, width: "110px", height: "32px", padding: "0", "font-weight": "bold", "font-size": "20px", "line-height": "32px", "text-align": "center", color: "#f60" },
        },
      ],
      script: `-- Bouncing logo: the "logo" box bounces around inside this box.
-- It changes colour every time it hits a wall.
local logo = box("logo")
local colours = { "#f60", "#39f", "#e3c", "#3c6", "#fc0" }
local x, y, dx, dy, c = 10, 30, 3, 2, 1

every(0.05, function()
  local gx, gy, gw, gh = self:bounds()
  local _, _, lw, lh = logo:bounds()
  x, y = x + dx, y + dy
  local hit = false
  if x < 4 or x > gw - lw - 4 then dx = -dx; hit = true end
  if y < 26 or y > gh - lh - 4 then dy = -dy; hit = true end
  if hit then
    c = c % #colours + 1
    logo:set_style("color", colours[c])
  end
  logo:move_to(gx + x, gy + y, { time = 0.05, ease = "linear" })
end)
`,
    },
  },

  "mood-ring": {
    label: "Mood ring",
    description: "A box that slowly drifts through colours. Click it to see today's mood.",
    box: {
      id: "mood-ring",
      type: "box",
      title: "Mood ring",
      props: { html: "<p>Click to read my mood.</p>" },
      style: { "text-align": "center", "font-size": "15px", "border-width": "3px", cursor: "pointer" },
      placement: { x: 0, y: 0, w: 240, h: 110 },
      script: `-- Mood ring: the border slowly drifts through colours.
-- Colour changes are kept slow on purpose (no flashing).
local moods = {
  { "#3366ff", "calm" }, { "#33cc99", "content" }, { "#ffcc00", "happy" },
  { "#ff6633", "excited" }, { "#cc33cc", "romantic" }, { "#666666", "stormy" },
}
local i = 1

every(2, function()
  i = i % #moods + 1
  self:set_style("border-color", moods[i][1])
end)

self:on("click", function()
  self:set_text("Mood: " .. moods[i][2])
end)
`,
    },
  },
};
