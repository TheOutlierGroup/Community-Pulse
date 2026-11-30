import test from 'node:test';
import assert from 'node:assert/strict';
import { doNothingScenarioText } from './orgRoutes.js';

test('plain Scenario A names the threshold instead of scores out of 40', () => {
  const text = doNothingScenarioText({
    adoptionScore: 26.1,
    sponsorshipScore: 23.3,
    highRiskPercent: 62,
    overloadedPercent: 8,
    plain: true,
    threshold: 28,
  });
  assert.doesNotMatch(text, /\/40/);
  assert.match(text, /^The change launches with Adoption and Sponsorship both below the acceptable threshold\./);
  assert.match(text, /62% of respondents in High Risk and 8% of managers overloaded/);
});

test('plain Scenario A handles one score above the threshold', () => {
  const text = doNothingScenarioText({ adoptionScore: 30, sponsorshipScore: 20, highRiskPercent: 0, overloadedPercent: 0, plain: true, threshold: 28 });
  assert.match(text, /Sponsorship below the acceptable threshold and Adoption above it/);
});

test('standard Scenario A still quotes scores out of 40', () => {
  const text = doNothingScenarioText({ adoptionScore: 26.1, sponsorshipScore: 23.3, highRiskPercent: 62, overloadedPercent: 0 });
  assert.match(text, /26\.1\/40/);
});
