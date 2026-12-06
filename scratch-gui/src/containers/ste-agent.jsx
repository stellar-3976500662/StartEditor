import {connect} from 'react-redux';

import SteAgent from '../components/ste-agent/ste-agent.jsx';
import {closeSteAgentPanel} from '../reducers/modals.js';

const mapStateToProps = state => ({
    visible: state.scratchGui.modals.steAgentPanel
});

const mapDispatchToProps = dispatch => ({
    onClose: () => dispatch(closeSteAgentPanel())
});

export default connect(mapStateToProps, mapDispatchToProps)(SteAgent);
