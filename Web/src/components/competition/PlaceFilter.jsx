import { useEffect } from 'react';
import PropTypes from 'prop-types';
import { MapPin } from 'lucide-react';
import { useCompetition } from '@/contexts/CompetitionContext';
import { competitionsIn, placeKey, placesOf } from '@/utils/competition/nearby';
import { Button, Select, TextLink } from '@/components/ui';

const PROBLEMS = {
  denied: 'Location is blocked. Allow it for this site in your browser and device settings, or choose a place.',
  unavailable: 'Your device could not share its location. Check that location is on, or choose a place.',
  imprecise: 'Your location is too rough to tell the city. Choose a place instead.',
  failed: 'We could not find your town. Try again, or choose a place.',
};

/**
 * "Which place?" above the level and competition lists. Never blocks: with no
 * location the list below it is simply every place.
 *
 * @param {Array} competitions - every meet this user can choose, for the picker
 * @param {Array} [listed] - the meets the list below draws from (one level's)
 */
const PlaceFilter = ({ competitions, listed = competitions }) => {
  const { nearby: { place, status, locate, setPlace } } = useCompetition();
  const town = place?.town || '';
  const within = place?.located ? 'near' : 'in';

  // Permission already given on an earlier visit: no tap needed. Browsers
  // without the Permissions API wait for the button.
  useEffect(() => {
    if (place || status !== 'idle') return undefined;
    let cancelled = false;
    navigator.permissions?.query({ name: 'geolocation' })
      .then((permission) => { if (!cancelled && permission.state === 'granted') locate(); })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, []);

  const options = placesOf(competitions);
  const chosen = options.find((option) => placeKey(option) === placeKey(town));
  const noneHere = town && listed.length > 0 && competitionsIn(listed, place.names).length === 0;

  const message = PROBLEMS[status]
    || (status === 'locating' && 'Finding your location…')
    || (noneHere && `No competitions ${within} ${town} here. Showing all places.`)
    || (town && `Showing competitions ${within} ${town}.`)
    || 'Share your location to see competitions near you first. We do not save your position.';

  return (
    <div className="grid gap-2 mb-5 shrink-0 [@media(max-height:500px)]:mb-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-40">
          <Select
            aria-label="Place"
            value={chosen || town}
            onChange={(e) => setPlace({ town: e.target.value, names: e.target.value ? [e.target.value] : [] })}
          >
            <option value="">All places</option>
            {town && !chosen && <option value={town}>{town}</option>}
            {options.map((option) => <option key={option} value={option}>{option}</option>)}
          </Select>
        </div>
        {town ? (
          <Button variant="line" onClick={() => setPlace({ town: '', names: [] })}>Show all places</Button>
        ) : (
          <Button variant="line" icon={MapPin} loading={status === 'locating'} onClick={locate}>Use my location</Button>
        )}
      </div>
      <p role="status" className="type-caption text-fg-muted m-0">
        {message}
        {place?.located && town && <> Town data: <TextLink href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</TextLink></>}
      </p>
    </div>
  );
};

PlaceFilter.propTypes = {
  competitions: PropTypes.array.isRequired,
  listed: PropTypes.array,
};

export default PlaceFilter;
