import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bindingConstraints, describeConstraints, explain } from '../web/js/constraints.js';

const flow = (INTERCONNECTORID, MWFLOW, EXPORTLIMIT, IMPORTLIMIT) => ({ INTERCONNECTORID, INTERVENTION: '0', MWFLOW, EXPORTLIMIT, IMPORTLIMIT, EXPORTGENCONID: 'HIGH', IMPORTGENCONID: 'LOW' });
const limit = (CONSTRAINTID, MARGINALVALUE) => ({ SETTLEMENTDATE: '2026/12/27 15:50:00', CONSTRAINTID, INTERVENTION: '0', MARGINALVALUE });

test('binding constraints are the ones with a cost, dearest first, and may set a flow limit', () => {
  const found = bindingConstraints({
    'DISPATCH.INTERCONNECTORRES': [flow('VIC1-NSW1', '-275', '-275', '-963'), flow('T-V-MNSP1', '-373', '-217', '-373'), flow('V-SA', '-303', '562', '-600'), flow('V-S-MNSP1', '0', '0', '0')],
    'DISPATCH.CONSTRAINT': [limit('SMALL', '0.01'), limit('NONE', '0'), limit('HIGH', '-204'), limit('F_X', '12'), limit('FIXED', '-26912000')],
  });
  assert.deepEqual(found.binding.map(({ id }) => id), ['FIXED', 'HIGH', 'F_X', 'SMALL']);
  assert.deepEqual(found.setBy, { 'VIC1-NSW1': 'HIGH', 'T-V-MNSP1': 'LOW' });

  const { main, rest, frequency } = describeConstraints(found, { HIGH: ['Out= Nil, avoid O/L A to B (1) on trip of Nil, Feedback', 'NSW Generation'] });
  assert.deepEqual(main, [{ id: 'HIGH', cost: 204, affects: 'NSW Generation', links: ['VIC1-NSW1'], place: 'A to B', why: 'It was as full as it can safely run.' }]);
  assert.deepEqual(rest.map(({ id }) => id), ['FIXED', 'F_X', 'SMALL']);
  assert.equal(frequency, 1);
});

test("AEMO's descriptions become plain English", () => {
  const cases = {
    'Out= Nil, avoid O/L Gunnedah to Tamworth (969) on trip of Nil, Feedback. Metering is used as specified in OM520 [Note: swamped with 96M]': ['Gunnedah to Tamworth', 'It was as full as it can safely run.'],
    'Out= NIL, avoid O/L Mulwala to Corowa (996/2) 132kV line on trip of Finley to Uranquinty (99A) 132kV line, Feedback': ['Mulwala to Corowa', 'It would overload if the Finley to Uranquinty line tripped.'],
    'Out= NIL, avoid O/L Templers to Dorrien 132kV line on trip of Templers West 132/275kV transformer, Feedback': ['Templers to Dorrien', 'It would overload if the Templers West transformer tripped.'],
    'Out=Nil, limit Wagga to Lower Tumut (051) 330kV line flow to avoid voltage collapse post contingency trip of line 51, Feedback': ['Wagga to Lower Tumut', 'Voltage could collapse if line 51 tripped.'],
    'Out = Murraylink, avoid voltage collapse at Southern NSW for loss of the largest Vic generating unit or Basslink': [
      'Southern NSW',
      'While Murraylink is out of service, voltage could collapse if the largest Vic generating unit or Basslink tripped.',
    ],
    'Out=Nil, Rate of Change (Vic to Tas) constraint (200 MW / 5 Min) for Basslink': ['Basslink', 'Its flow can only change by 200 MW every 5 minutes.'],
    'NSW to SA on PEC upper transfer limit of 350 MW. For testing PEC stage 2': ['NSW to SA on PEC', 'Its flow is held to 350 MW during testing.'],
    'Negative Residue Management constraint for VIC to NSW flow': ['VIC to NSW flow', 'AEMO is holding it back, so the market loses less money on power moving against price.'],
    'Soft Ramping constraint for constraint S>V_460, Effective Date: 28/02/2025, Version: 1': ['Ramping', 'This brings in S>V_460 gradually.'],
  };
  for (const [description, [place, why]] of Object.entries(cases)) assert.deepEqual(explain(description), { place, why });
});

test("a description that doesn't fit a pattern keeps AEMO's words", () => {
  assert.deepEqual(explain('Out=PEC loop closed, NIL major outages around PEC loop. Feedback.'), { place: '', why: 'Out=PEC loop closed, NIL major outages around PEC loop.' });
  assert.deepEqual(explain('Out= Nil, limit Basslink to 350 MW'), { place: '', why: 'Limit Basslink to 350 MW.' });
});
