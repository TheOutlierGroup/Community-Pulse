import { ClipboardList, Hourglass, Sparkles } from 'lucide-react';

// Each path gets a colour, an icon and a three-step "will it stick" meter,
// so the audience can read the story before reading the words.
const PATH_STYLE = {
  'do-nothing': { letter: 'A', tone: 'red', Icon: Hourglass, stick: 1, stickLabel: 'Low' },
  'traditional-change': { letter: 'B', tone: 'amber', Icon: ClipboardList, stick: 2, stickLabel: 'Mixed' },
  'experiential-campaign': { letter: 'C', tone: 'green', Icon: Sparkles, stick: 3, stickLabel: 'High' },
};

function tagName(tag) {
  const parts = String(tag || '').split('·');
  return (parts[1] || parts[0] || '').trim();
}

/**
 * Event mode: the three "what happens next" scenarios as a visible,
 * colour-coded comparison (A do nothing, B traditional, C experiential).
 */
export default function EventScenarios({ scenarios }) {
  const list = (Array.isArray(scenarios) ? scenarios : []).filter((s) => PATH_STYLE[s?.id]);
  if (!list.length) return null;
  return (
    <section className="card event-scenarios" aria-labelledby="event-scenarios-title">
      <h3 id="event-scenarios-title" className="event-scenarios__title">
        Three paths from here
      </h3>
      <div className="event-scenarios__grid">
        {list.map((scenario) => {
          const style = PATH_STYLE[scenario.id];
          const { Icon } = style;
          return (
            <article key={scenario.id} className={`event-scenario event-scenario--${style.tone}`}>
              <header className="event-scenario__band">
                <span className="event-scenario__letter" aria-hidden="true">
                  {style.letter}
                </span>
                <div className="event-scenario__heading">
                  <p className="event-scenario__tag">
                    Scenario {style.letter} · {tagName(scenario.tag)}
                  </p>
                  <h4 className="event-scenario__title">{scenario.title}</h4>
                </div>
                <Icon className="event-scenario__icon" size={30} strokeWidth={1.75} aria-hidden="true" />
              </header>
              <div className="event-scenario__body">
                <p>{scenario.textAPlain || scenario.textA}</p>
                <p>{scenario.textB}</p>
              </div>
              <footer className="event-scenario__outcome">
                <div className="event-scenario__meter-row">
                  <span className="event-scenario__meter-label">Chance the change sticks</span>
                  <span className="event-scenario__meter-value">{style.stickLabel}</span>
                </div>
                <div
                  className="event-scenario__meter"
                  role="img"
                  aria-label={`Chance the change sticks: ${style.stickLabel}`}
                >
                  {[1, 2, 3].map((step) => (
                    <span key={step} className={step <= style.stick ? 'is-on' : undefined} />
                  ))}
                </div>
                <p className="event-scenario__projected">
                  <strong>Projected outcome:</strong> {scenario.outcome}
                </p>
              </footer>
            </article>
          );
        })}
      </div>
    </section>
  );
}
