'use strict';

const React = require('react');
const { Button, Icon, Message, Table } = require('semantic-ui-react');

/**
 * Lists setup checks from GET /services/setup/checks.
 * The parent decides whether Next is allowed from `onChecks`.
 */
class SetupSystemChecks extends React.Component {
  constructor (props) {
    super(props);
    this.state = {
      loading: true,
      error: null,
      checks: []
    };
  }

  componentDidMount () {
    this.load();
  }

  componentWillUnmount () {
    this._unmounted = true;
  }

  load = async () => {
    this.setState({ loading: true, error: null });
    try {
      const response = await fetch('/services/setup/checks', {
        headers: { Accept: 'application/json' }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(data.message || data.error || 'Could not check this computer');
      }
      const checks = Array.isArray(data.checks) ? data.checks : [];
      if (this._unmounted) return;
      this.setState({ loading: false, checks });
      if (this.props.onChecks) this.props.onChecks(checks);
    } catch (err) {
      if (this._unmounted) return;
      this.setState({
        loading: false,
        checks: [],
        error: (err && err.message) || 'Could not check this computer'
      });
      if (this.props.onChecks) this.props.onChecks([]);
    }
  };

  render () {
    const { loading, error, checks } = this.state;
    return (
      <div data-testid="setup-system-checks">
        <p>Setup continues after every required check is ready.</p>
        {error ? <Message negative content={error} /> : null}
        <Table compact basic="very" unstackable>
          <Table.Header>
            <Table.Row>
              <Table.HeaderCell>Check</Table.HeaderCell>
              <Table.HeaderCell>Status</Table.HeaderCell>
            </Table.Row>
          </Table.Header>
          <Table.Body>
            {loading && checks.length === 0 ? (
              <Table.Row>
                <Table.Cell colSpan="2">Checking this computer…</Table.Cell>
              </Table.Row>
            ) : checks.map((row) => (
              <Table.Row key={row.id} data-testid={'setup-system-check-' + row.id}>
                <Table.Cell>
                  {row.label}
                  {row.required ? null : <div style={{ color: '#767676' }}>Not required</div>}
                </Table.Cell>
                <Table.Cell>
                  <Icon name={row.ok ? 'check' : 'close'} color={row.ok ? 'green' : 'red'} />
                  {row.detail || (row.ok ? 'Ready' : 'Not ready')}
                </Table.Cell>
              </Table.Row>
            ))}
          </Table.Body>
        </Table>
        <Button
          type="button"
          size="small"
          onClick={this.load}
          disabled={loading}
          loading={loading}
          data-testid="setup-system-checks-refresh"
        >
          Check again
        </Button>
      </div>
    );
  }
}

module.exports = SetupSystemChecks;
