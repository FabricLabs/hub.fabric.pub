'use strict';

const React = require('react');
const { Link, useLocation } = require('react-router-dom');
const { Breadcrumb, Segment } = require('semantic-ui-react');
const { hubBreadcrumbs } = require('../functions/hubBreadcrumbs');
const t = require('../locales/en');

const labels = t.shell.breadcrumbs;

/**
 * Breadcrumb panel under the top header: where the current page sits under
 * the top-level menu. Hidden on Home.
 */
function HubBreadcrumbs () {
  const location = useLocation();
  const crumbs = hubBreadcrumbs(location && location.pathname, {
    search: location && location.search,
    labels
  });
  if (crumbs.length < 2) return null;

  return (
    <Segment
      as="nav"
      secondary
      className="hub-breadcrumbs"
      aria-label={labels.label}
      data-testid="hub-breadcrumbs"
      style={{
        padding: '0.5em 1em',
        margin: '-0.5rem 0 1rem',
        overflowX: 'auto',
        whiteSpace: 'nowrap'
      }}
    >
      <Breadcrumb size="small">
        {crumbs.map((c, i) => (
          <React.Fragment key={`${i}:${c.to || c.label}`}>
            {i > 0 ? <Breadcrumb.Divider icon="right angle" /> : null}
            {c.to ? (
              <Breadcrumb.Section as={Link} to={c.to}>{c.label}</Breadcrumb.Section>
            ) : (
              <Breadcrumb.Section active aria-current={i === crumbs.length - 1 ? 'page' : undefined}>
                {c.label}
              </Breadcrumb.Section>
            )}
          </React.Fragment>
        ))}
      </Breadcrumb>
    </Segment>
  );
}

module.exports = HubBreadcrumbs;
