import { PAGE_PATHS } from './routes.js'

export const SITE_URL = 'https://maplestory-calculator.onrender.com'
export const PAGE_CONTENT = {
  home: {
    title: 'MapleStory Calculators | Maple Workshop',
    heading: 'MapleStory upgrade calculators',
    description: 'Compare MapleStory Star Force costs, flame probabilities, potential cube odds, and recommended equipment upgrades with class-based stat weights.',
    guideHeading: 'Understand your next upgrade',
    guideSubtitle: 'Practical examples, scoring assumptions, and how to read your results.',
    sections: [
      ['Choose your next upgrade', 'Use Star Force to estimate enhancement costs and booms, Flames to find the odds of a target score, or Potential to estimate how many cubes you need. The equipment planner compares upgrades across your saved gear.', null, 'compass'],
      ['Compare costs, not just bigger numbers', 'An upgrade with a larger expected stat gain can still be less efficient if it costs much more. The equipment planner compares weighted score gain per meso; changing your stat weights can change the order.', null, 'compare'],
      ['Keep your equipment setup', 'Equipment and recorded stats are saved in this browser. Export JSON to keep a backup or move your setup to another device. Calculator results are estimates, not guaranteed outcomes.', null, 'book'],
      ['What can I calculate with MapleStory upgrade tools?', 'Plan Star Force enhancement costs, flame-score probabilities, potential cube odds, and a recommended equipment upgrade order. Each calculator estimates outcomes from the settings you choose; the equipment planner compares expected score gains against meso costs.', null, 'calculator'],
    ],
  },
  starforce: {
    title: 'MapleStory Star Force Calculator | Maple Workshop',
    heading: 'MapleStory Star Force calculator',
    description: 'Estimate MapleStory Star Force costs, mesos, attempts, and booms. Compare event settings, MVP rank, safeguards, and enhancement strategies.',
    guideHeading: 'Understanding Star Force',
    guideSubtitle: 'Explore enhancement modes, safeguards, expected booms, and cost estimates.',
    sections: [
      ['How to estimate Star Force costs', 'Enter your equipment level, current stars, and target stars. Set enhancement modes, applicable safeguards, replacement cost, MVP discount, and event settings to match the scenario you want to compare.', null, 'calculator'],
      ['Example: compare 17 to 22 stars', 'Choose a level-200 item, set its current stars to 17 and target to 22, then calculate. Compare strategies with the same replacement cost and event settings so that cost and destruction-risk differences are meaningful.', null, 'compare'],
      ['What do expected booms and safeguards mean?', 'Expected booms is an average number of destructions across many attempts to reach your target. Recovery and retries contribute to the estimated cost. Applicable safeguards trade additional spending for protection at eligible stars; a fractional boom estimate is an average, not a possible single-run outcome.', null, 'shield'],
      ['Expected cost is not a guaranteed budget', 'A result of 10B mesos would mean an average cost of 10B, not certainty of finishing with that budget. Use the budget probability tools to compare chances of success with different spending limits.', null, 'coin'],
      ['What changes a Star Force cost estimate?', 'The estimate depends on equipment level, starting and target stars, selected enhancement modes, and applicable safeguards. MVP rank and Star Force events such as Shining Star Force Sunday can change modeled costs; replacement cost matters when destruction and recovery are part of the selected scenario.', null, 'info'],
    ],
  },
  flame: {
    title: 'MapleStory Flame Calculator | Maple Workshop',
    heading: 'MapleStory flame calculator',
    description: 'Calculate MapleStory flame scores and the probability of reaching a target with your class, equipment, flame type, and stat weights.',
    guideHeading: 'Understanding Flame Probability',
    guideSubtitle: 'Learn how weighted flame scores and independent roll probabilities are interpreted.',
    sections: [
      ['What is a flame score?', 'Flame score combines relevant stats using your selected weights. Main stat, secondary stat, attack, and all-stat percentage can contribute differently. It is a comparison score, not a direct damage prediction.', null, 'flame'],
      ['Example: a 120-point armor flame', 'Select your class, level-150 armor, boss-equipment status, and Black Flames. Set the target score to 120 and review the weights before calculating. Changing the item type, level, or weights changes the probability.', null, 'target'],
      ['How many flames will I need?', 'For independent rolls with success probability p, the average number of rolls until success is 1/p. A hypothetical 1% chance means 100 rolls on average, but only about a 63.4% chance of at least one success in 100 rolls.', null, 'chart'],
      ['Armor and weapon flames', 'Weapons use weapon-specific inputs such as base attack or magic attack. Boss-equipment status and flame type also affect the modeled outcomes. Enter the actual item settings before comparing targets.', null, 'sword'],
      ['How do I calculate a MapleStory flame score?', 'Choose your class and equipment, set the relevant flame type and stat weights, then enter a target score. The calculator estimates the chance that a flame meets the target; the probability depends on the selected item and flame assumptions.', null, 'calculator'],
    ],
  },
  potential: {
    title: 'MapleStory Potential Calculator | Maple Workshop',
    heading: 'MapleStory potential and cube calculator',
    description: 'Estimate MapleStory potential and cube odds, expected cube counts, and meso costs for Legendary stat targets on your equipment.',
    guideHeading: 'Understanding Potential',
    guideSubtitle: 'See how target requirements, cube probabilities, and budget estimates work.',
    sections: [
      ['Calculate a potential target', 'Choose your equipment type, level, and cube, then enter the stat requirements you want on one roll. The calculator evaluates the combined target, rather than treating each requested stat as a separate success.', null, 'cube'],
      ['Example: a Legendary STR accessory', 'Choose an accessory and enter a total STR-percent target appropriate to your equipment. Compare the cube-count or budget results while keeping the equipment level and target fixed. These calculations start at Legendary and exclude tier-up costs.', null, 'target'],
      ['Probability versus certainty', 'For a hypothetical 1% success chance per independent cube, 100 cubes gives about a 63.4% chance of at least one success: 1 − (1 − 0.01)^100. The average number required and the number needed for a chosen confidence level are different measures.', null, 'chart'],
      ['KMS probabilities and GMS values', 'The potential model uses bundled KMS Legendary main-potential probabilities with GMS line-value adjustments. Results are estimates, not independently verified GMS probabilities. Bonus potential and tier-ups are not modeled.', null, 'globe'],
      ['How many cubes does a potential target need?', 'Select the equipment and cube, then enter all the stat requirements that must appear on one roll. The calculator estimates the target probability, expected cube count, and meso budget using the selected cube assumptions. Potential calculations start at Legendary and do not include tier-up costs.', null, 'calculator'],
    ],
  },
  equipment: {
    title: 'MapleStory Upgrade Order Planner | Maple Workshop',
    heading: 'MapleStory equipment upgrade planner',
    description: 'Find a MapleStory equipment upgrade order by comparing Star Force, flame, and potential upgrades using expected score gain per meso.',
    guideHeading: 'Understanding Your Upgrade Plan',
    guideSubtitle: 'Explore the scoring, assumptions, and equipment mechanics behind the recommended order.',
    sections: [
      ['Find an equipment upgrade order', 'Build your equipment set, save it, and record current stars, flame lines, and potential. Set score weights for your class, calculate, and open Overall to compare the next upgrades across your equipment.', null, 'list'],
      ['Recalculate after actual upgrades', 'This is a greedy projection using expected outcomes, not a globally optimal or guaranteed spending plan. Later steps may start from an average roll that differs from your actual result. Potential calculations assume Legendary and exclude tier-up costs.', null, 'refresh'],
      ['Laddering with a spare item', 'Laddering keeps the equipped copy safe while a second copy is enhanced. For example, compare a 24-star ring with 33% STR potential against a 23-star spare with 13% STR. The planner includes required spare rerolls and Star Force costs before swapping only when the combined score improves. Original and Spare labels distinguish the copies throughout the projection.', null, 'copy'],
      ['Source of Suffering transfers', 'Compare two alternatives: transfer onto equipped SoS to retain its flame and rebuild potential, or use a spare and include any needed flame and potential preparation. Transfer Hammer consumes the Gollux donor and gives SoS the donor’s stars minus one. The finished item must improve both stars and total score.', 'sos-transfer-guide', 'transfer'],
      ['Transfer targets and recovery', 'The planner prioritizes fewer SoS booms, then meso efficiency. Transfers land at least at 22 stars and the equipped star level. Further SoS taps respect its upgrade cap; the donor limit only caps donor enhancement. After a boom, restore the trace and transfer a rebuilt donor rather than tapping SoS from low stars.', null, 'shield'],
      ['Transfer cost assumptions', 'The first donor and initial spare are assumed owned; missing spare stats count as zero. Replacement copies are assumed available at the entered costs, and replacement donors start at zero stars. Enable Potential and enter a Legendary tier-up estimate; zero means free. Preparation happens after Star Force and starts from zero potential score. Recalculate after each SoS sequence using actual results.', null, 'coin'],
      ['Example: compare a ring with an armor upgrade', 'Record a ring at 17 stars and an armor piece with its current flame lines. Enable Star Force and Flames, then calculate. The Overall tab compares the available star upgrades with flame improvements under the same score weights. Rings do not receive flames.', null, 'compare'],
      ['Why a larger upgrade may rank lower', 'Efficiency divides expected score gain by expected meso cost. For example, a hypothetical 20-point gain costing 1B is more efficient than a 30-point gain costing 2B. Replacement costs and event settings can change Star Force rankings.', null, 'chart'],
      ['How does a MapleStory upgrade order get ranked?', 'The planner compares enabled Star Force, flame, and potential upgrades by expected score gain per meso using your equipment, event assumptions, and score weights. The recommended path is a greedy projection, not a guaranteed or globally optimal spending plan; recalculate after recording your actual upgrade results.', null, 'calculator'],
    ],
  },
  bugs: {
    title: 'Maple Workshop | Report a Bug',
    heading: 'Help improve the MapleStory calculator',
    description: "Report incorrect calculations or problems with Maple Workshop's MapleStory tools. Include your inputs, reproduction steps, and expected results.",
    sections: [],
  },
  soul: {
    title: 'Soul Amplification Calculator | Maple Workshop',
    heading: 'Soul Amplification Calculator',
    description: 'Estimate KMS Soul Amplification costs, attempts, materials, pity and budget success probabilities.',
    guideHeading: 'Understanding Soul Amplification',
    guideSubtitle: 'KMS rules, remaining costs and optional community reports.',
    sections: [
      ['Plan the next amplification', 'Select current and target levels, enter prior failures at the current stage, and value each Soul Ether. All displayed costs cover future attempts only.', null, 'calculator'],
      ['Pity guarantees the following attempt', 'Failed attempts increase success probability. Once the gauge is full, the next attempt succeeds and still consumes one Soul Ether and the enhancement cost.', null, 'shield'],
      ['Community participation is optional', 'Only manually reported actual attempts enter community statistics. These self-reported data are separate from calculator use and never change theoretical results. GMS rules are not assumed.', null, 'info'],
    ],
  },
  soulpotential: {
    title: 'Soul Potential Calculator | Maple Workshop',
    heading: 'Soul Potential Calculator',
    description: 'Calculate KMS Soul Potential tier-ups, pity, Miracle Time, exact line targets and mixed stat goals at each amplification level.',
    guideHeading: 'Understanding Soul Potential',
    guideSubtitle: 'Tier-up costs, option identities and amplification previews.',
    sections: [
      ['Choose tier-up or potential rolling', 'Tier-up combines rank-specific rates, costs and pity. Rolling uses the selected rank and amplification level; it does not combine automatic rank changes with acquiring target lines.', null, 'calculator'],
      ['Keep prime and non-prime identities', 'Prime options have the same source rank as the potential. Non-prime options come from the rank below. Amplification changes their values without rerolling or changing their identities.', null, 'info'],
      ['Combine exact lines and total stats', 'Ordered targets constrain specific positions. Unordered targets match distinct positions without counting a result twice. Minimum totals and line requirements must all be satisfied together. All Stats contributes to the four main stats and IED stacks multiplicatively.', null, 'compare'],
      ['Read approximation labels', 'Tier-up results are exact for the bundled model. Rolling models rejection of identical consecutive results; long-tail percentiles and budget probabilities are labeled when approximated. No GMS rates are assumed.', null, 'book'],
    ],
  },
}

export function pageMetadata(page) {
  const content = PAGE_CONTENT[page]
  return content ? { ...content, canonical: SITE_URL + PAGE_PATHS[page] }
    : { title: 'Maple Workshop | Page Not Found', heading: 'Page not found',
        description: 'Choose a MapleStory calculator or the equipment upgrade planner.', canonical: null }
}
