import { mountView } from './bridge'
import { RoutineProposals } from './RoutineProposalCard'
import './theme.css'

mountView(({ params }, client) => params.chatId && <RoutineProposals key={params.chatId} client={client} chatId={params.chatId}/>)
