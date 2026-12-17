import { Link } from 'react-router-dom';
import { Page } from '../components/Shell';

export default function NotFound() {
  return (
    <Page narrow>
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-2 text-sm text-muted">That address does not exist.</p>
      <Link to="/" className="btn-secondary mt-6">Back to home</Link>
    </Page>
  );
}
