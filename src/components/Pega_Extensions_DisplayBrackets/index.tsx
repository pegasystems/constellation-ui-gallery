import { withConfiguration } from '@pega/cosmos-react-core';
import { Bracket, fromRounds, type Match, type RoundInput } from 'react-brackets';
import '@react-brackets/theme/theme.css';
import styled from 'styled-components';
import '../shared/create-nonce';

const BracketArea = styled.div`
  [data-scope='bracket'][data-part='root'] {
    --rb-match-width: 10.625rem;
    --rb-column-gap: 2.5rem;
    --rb-match-gap: 2rem;
  }

  [data-scope='bracket'][data-part='round-title'] {
    color: var(--rb-text);
    font-size: 0.875rem;
    letter-spacing: normal;
    text-transform: none;
  }

  [data-scope='bracket'][data-part='cell'] {
    padding-block: 0.75rem;
  }

  [data-scope='bracket'][data-part='match'] {
    overflow: visible;
    border: 0;
    border-radius: 0;
    background: transparent;
    box-shadow: none;
  }

  .tournament-match-card {
    width: 100%;
    overflow: hidden;
    border: 0.0625rem solid #b8c0cc;
    border-radius: 0.25rem;
    background: #ffffff;
    box-shadow: 0 0.0625rem 0.125rem rgb(0 0 0 / 0.2);
  }

  [data-scope='bracket'][data-part='participant'] {
    padding: 0.25rem 0.5rem;
    color: #000000;
  }

  .tournament-match-card [data-winner] {
    background: green;
    color: #ffffff;
  }

  [data-scope='bracket'][data-part='participant']:first-of-type {
    border-bottom: 0.0625rem solid #e0e0e0;
  }

  .tournament-match-id {
    margin-top: 0.125rem;
    font-size: 0.75rem;
    line-height: 1rem;
    text-align: center;
  }
`;

type TournamentTeam = {
  id?: string;
  name: string;
};

type TournamentRound = {
  title: string;
  seeds: {
    id?: string;
    date?: string;
    winner?: string;
    teams: [TournamentTeam, TournamentTeam];
  }[];
};

type TournamentData = {
  bracket: TournamentRound[];
};

export type PegaExtensionsTournamentProps = {
  JsonField: string;
  getPConnect: () => typeof PConnect;
};

const CustomMatch = ({ match }: { match: Match }) => {
  return (
    <Bracket.Match>
      <div className='tournament-match-card'>
        <Bracket.Participant slot={0}>{({ participant }) => participant?.name ?? 'TBD'}</Bracket.Participant>
        <Bracket.Participant slot={1}>{({ participant }) => participant?.name ?? 'TBD'}</Bracket.Participant>
      </div>
      <div className='tournament-match-id'>Match ID: {match.id}</div>
    </Bracket.Match>
  );
};

export const PegaExtensionsTournament = (props: PegaExtensionsTournamentProps) => {
  const { JsonField } = props;
  const json = JsonField ? (JSON.parse(JsonField) as TournamentData[]) : [];
  const legacyRounds = Array.isArray(json) && Array.isArray(json[0]?.bracket) ? json[0].bracket : [];
  const rounds: RoundInput[] = legacyRounds.map((round) => ({
    name: round.title,
    matches: round.seeds.map((seed) => ({
      id: seed.id,
      scheduledAt: seed.date,
      participants: [
        { id: seed.teams[0].id ?? seed.teams[0].name, name: seed.teams[0].name },
        { id: seed.teams[1].id ?? seed.teams[1].name, name: seed.teams[1].name },
      ],
      winner: seed.winner === seed.teams[0].name ? 0 : seed.winner === seed.teams[1].name ? 1 : undefined,
    })),
  }));

  if (rounds.length === 0) return null;

  return (
    <BracketArea>
      <Bracket stage={fromRounds(rounds)} renderMatch={(match) => <CustomMatch match={match} />} />
    </BracketArea>
  );
};
export default withConfiguration(PegaExtensionsTournament);
