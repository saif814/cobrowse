import { Route, Routes } from 'react-router-dom';
import Create from './pages/Create';
import Home from './pages/Home';
import JoinCode from './pages/JoinCode';
import NotFound from './pages/NotFound';
import Room from './pages/Room';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/create" element={<Create />} />
      <Route path="/join" element={<JoinCode />} />
      <Route path="/r/:ref" element={<Room />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
